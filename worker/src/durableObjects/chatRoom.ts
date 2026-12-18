import type { Env } from '../config/env'
import { withD1Retry } from '../utils/db'
import { logStructured } from '../utils/log'

const CHAT_MESSAGE_MAX_LENGTH = 2000
const CHAT_FRAME_MAX_LENGTH = 24_000
const CHAT_RATE_LIMIT_WINDOW_MS = 10_000
const CHAT_RATE_LIMIT_MAX_MESSAGES = 10
const CHAT_MAX_CONNECTIONS_PER_USER = 3
const CHAT_SESSION_CHECK_INTERVAL_MS = 5_000
const CHAT_SESSION_QUERY_BATCH_SIZE = 90

type ChatSocketUser = {
  id: string
  username: string
  sessionId: string
}

type ChatMessage = {
  id: number
  message_id: string
  user_id: string
  username: string
  content: string
  created_at: string
}

type IncomingChatMessage = {
  type: 'message.send'
  content: string
  request_id?: string
}

type StoredRateLimit = {
  windowStartedAt: number
  messageCount: number
}

function getSocketUser(socket: WebSocket): ChatSocketUser | null {
  const value = socket.deserializeAttachment() as ChatSocketUser | null
  if (
    !value ||
    typeof value.id !== 'string' ||
    typeof value.username !== 'string' ||
    typeof value.sessionId !== 'string'
  )
    return null
  return value
}

function sendError(socket: WebSocket, code: string, requestId?: string): void {
  try {
    socket.send(
      JSON.stringify({ type: 'error', code, ...(requestId ? { request_id: requestId } : {}) })
    )
  } catch {
    // A disconnected client cannot receive the error response.
  }
}

function toWireMessage(row: ChatMessage) {
  return {
    id: String(row.id),
    message_id: row.message_id,
    user_id: row.user_id,
    username: row.username,
    content: row.content,
    created_at: row.created_at,
  }
}

/**
 * Single global public chat room. WebSocket connections hibernate while idle,
 * and D1 remains the durable source for message history.
 */
export class ChatRoom {
  private messageQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Not Found', { status: 404 })
    }

    const userId = String(request.headers.get('X-Flares3-Chat-User-Id') || '').trim()
    const username = String(request.headers.get('X-Flares3-Chat-Username') || '').trim()
    const sessionId = String(request.headers.get('X-Flares3-Chat-Session-Id') || '').trim()
    if (
      !userId ||
      !username ||
      !sessionId ||
      userId.length > 128 ||
      username.length > 128 ||
      sessionId.length > 128
    ) {
      return new Response('Unauthorized', { status: 401 })
    }

    const user: ChatSocketUser = { id: userId, username, sessionId }
    const userConnections = this.ctx
      .getWebSockets()
      .filter((socket) => getSocketUser(socket)?.id === user.id).length
    if (userConnections >= CHAT_MAX_CONNECTIONS_PER_USER) {
      return new Response('Too Many Connections', { status: 429 })
    }

    try {
      await this.ctx.storage.setAlarm(Date.now() + CHAT_SESSION_CHECK_INTERVAL_MS)
    } catch {
      logStructured('error', 'chat.websocket_unavailable', { reason: 'alarm_setup_failed' })
      return new Response('Chat session validation unavailable', { status: 503 })
    }

    const pair = new WebSocketPair()
    const client = pair[0]
    const server = pair[1]
    this.ctx.acceptWebSocket(server, ['global'])
    server.serializeAttachment(user)

    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const queued = this.messageQueue.then(() => this.handleMessage(socket, message))
    this.messageQueue = queued.catch(() => {})
    return queued
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    // Current Workers compatibility dates complete the close handshake automatically.
    // Retain a safe explicit close for older local runtimes.
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) {
      try {
        socket.close(code, reason)
      } catch {
        // The peer may have already completed the handshake.
      }
    }
  }

  async alarm(): Promise<void> {
    const sockets = this.ctx.getWebSockets('global')
    if (!sockets.length) return

    const connected = sockets.map((socket) => ({ socket, user: getSocketUser(socket) }))
    const validUsersBySession = new Map<string, string>()
    const sessionIds = [...new Set(connected.flatMap(({ user }) => (user ? [user.sessionId] : [])))]
    const now = new Date().toISOString()

    try {
      for (let offset = 0; offset < sessionIds.length; offset += CHAT_SESSION_QUERY_BATCH_SIZE) {
        const batch = sessionIds.slice(offset, offset + CHAT_SESSION_QUERY_BATCH_SIZE)
        if (!batch.length) continue
        const placeholders = batch.map(() => '?').join(', ')
        const { results } = await withD1Retry(this.env.DB)
          .prepare(
            `SELECT sessions.id, sessions.user_id
               FROM sessions
               INNER JOIN users ON users.id = sessions.user_id
              WHERE sessions.id IN (${placeholders})
                AND sessions.revoked_at IS NULL
                AND sessions.expires_at > ?
                AND users.status = 'active'`
          )
          .bind(...batch, now)
          .all<{ id: string; user_id: string }>()
        for (const row of results || []) validUsersBySession.set(row.id, row.user_id)
      }
    } catch {
      logStructured('warn', 'chat.session_validation_failed', {
        retryInMs: CHAT_SESSION_CHECK_INTERVAL_MS,
      })
      await this.ctx.storage.setAlarm(Date.now() + CHAT_SESSION_CHECK_INTERVAL_MS)
      return
    }

    for (const { socket, user } of connected) {
      if (user && validUsersBySession.get(user.sessionId) === user.id) continue
      try {
        socket.close(1008, 'Login session is no longer active')
      } catch {
        // The connection may already be closed.
      }
    }

    if (this.ctx.getWebSockets('global').length) {
      await this.ctx.storage.setAlarm(Date.now() + CHAT_SESSION_CHECK_INTERVAL_MS)
    }
  }

  private async handleMessage(socket: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    const user = getSocketUser(socket)
    if (!user) {
      sendError(socket, 'chat_session_invalid')
      socket.close(1008, 'Chat session is invalid')
      return
    }

    if (typeof rawMessage !== 'string' || rawMessage.length > CHAT_FRAME_MAX_LENGTH) {
      sendError(socket, 'chat_invalid_message')
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(rawMessage)
    } catch {
      sendError(socket, 'chat_invalid_message')
      return
    }

    if (!payload || typeof payload !== 'object') {
      sendError(socket, 'chat_invalid_message')
      return
    }
    const incoming = payload as Partial<IncomingChatMessage>
    const requestId =
      typeof incoming.request_id === 'string' && /^[0-9a-f-]{36}$/i.test(incoming.request_id)
        ? incoming.request_id
        : undefined
    if (incoming.type !== 'message.send' || typeof incoming.content !== 'string') {
      sendError(socket, 'chat_invalid_message', requestId)
      return
    }

    const content = incoming.content.trim()
    if (!content) {
      sendError(socket, 'chat_empty_message', requestId)
      return
    }
    if (Array.from(content).length > CHAT_MESSAGE_MAX_LENGTH) {
      sendError(socket, 'chat_message_too_long', requestId)
      return
    }

    try {
      if (!(await this.allowMessage(user.id))) {
        sendError(socket, 'chat_rate_limited', requestId)
        return
      }

      const messageId = crypto.randomUUID()
      const createdAt = new Date().toISOString()
      const db = withD1Retry(this.env.DB)
      let row = await db
        .prepare(
          `INSERT INTO chat_messages (message_id, user_id, username, content, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(message_id) DO NOTHING
           RETURNING id, message_id, user_id, username, content, created_at`
        )
        .bind(messageId, user.id, user.username, content, createdAt)
        .first<ChatMessage>()

      // The D1 retry wrapper may replay a write whose first response timed out.
      // The unique server message ID makes that replay idempotent.
      if (!row) {
        row = await db
          .prepare(
            `SELECT id, message_id, user_id, username, content, created_at
               FROM chat_messages WHERE message_id = ? LIMIT 1`
          )
          .bind(messageId)
          .first<ChatMessage>()
      }
      if (!row) throw new Error('chat_message_persist_failed')

      const event = JSON.stringify({
        type: 'message.created',
        message: toWireMessage(row),
        ...(requestId ? { request_id: requestId } : {}),
      })
      for (const connectedSocket of this.ctx.getWebSockets('global')) {
        try {
          connectedSocket.send(event)
        } catch {
          try {
            connectedSocket.close(1011, 'Unable to deliver chat message')
          } catch {
            // The connection is already gone.
          }
        }
      }
    } catch {
      sendError(socket, 'chat_message_failed', requestId)
    }
  }

  private async allowMessage(userId: string): Promise<boolean> {
    const now = Date.now()
    const key = `chat-rate-limit:${userId}`
    return this.ctx.storage.transaction(async (transaction) => {
      const current = await transaction.get<StoredRateLimit>(key)
      if (
        !current ||
        !Number.isFinite(current.windowStartedAt) ||
        !Number.isFinite(current.messageCount) ||
        now - current.windowStartedAt >= CHAT_RATE_LIMIT_WINDOW_MS ||
        now < current.windowStartedAt
      ) {
        await transaction.put(key, { windowStartedAt: now, messageCount: 1 })
        return true
      }
      if (current.messageCount >= CHAT_RATE_LIMIT_MAX_MESSAGES) return false

      await transaction.put(key, {
        windowStartedAt: current.windowStartedAt,
        messageCount: current.messageCount + 1,
      })
      return true
    })
  }
}
