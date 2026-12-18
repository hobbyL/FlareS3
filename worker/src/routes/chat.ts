import type { Env } from '../config/env'
import { getAuthKind, getSessionId, getUser } from './utils'
import { normalizePositiveInt } from '../utils/pagination'
import { withD1Retry } from '../utils/db'
import { logStructured } from '../utils/log'
import { jsonResponse } from '../utils/response'

const CHAT_MESSAGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const CHAT_DEFAULT_PAGE_SIZE = 50
const CHAT_MAX_PAGE_SIZE = 100

type ChatMessageRow = {
  id: number
  message_id: string
  user_id: string
  username: string
  content: string
  created_at: string
}

type CursorDirection = 'latest' | 'before' | 'after'

function requireChatSession(request: Request): Response | null {
  const user = getUser(request)
  if (!user) return jsonResponse({ error: '未授权' }, 401)
  if (user.status !== 'active') return jsonResponse({ error: '用户不可用' }, 403)
  if (getAuthKind(request) !== 'session' || !getSessionId(request)) {
    return jsonResponse({ error: '聊天室仅支持登录会话访问' }, 403)
  }
  return null
}

function parseCursor(value: string | null): number | null | undefined {
  if (value === null) return undefined
  if (!/^\d{1,16}$/.test(value)) return null
  const cursor = Number(value)
  return Number.isSafeInteger(cursor) && cursor > 0 ? cursor : null
}

function isLoopbackHostname(hostname: string): boolean {
  const value = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '127.0.0.1' || value === '::1'
}

function hasAllowedWebSocketOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin')
  if (!origin) return false
  try {
    const requestUrl = new URL(request.url)
    const originUrl = new URL(origin)
    if (requestUrl.origin === originUrl.origin) return true
    // Vite proxies localhost:18786 to Wrangler's localhost:18787 during local development.
    return isLoopbackHostname(requestUrl.hostname) && isLoopbackHostname(originUrl.hostname)
  } catch {
    return false
  }
}

function toChatMessage(row: ChatMessageRow) {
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
 * 获取全局聊天室历史消息，默认返回最近 50 条，最多 100 条。
 *
 * @route GET /api/chat/messages
 * @param request - HTTP 请求对象，需要有效的登录会话，不支持 PAT
 * @param env - Cloudflare Workers 环境变量
 * @returns JSON 响应，按时间升序返回消息、下一游标和剩余页标记
 *
 * @example
 * // 成功响应 (200)
 * { "messages": [{ "id": "12", "message_id": "uuid", "user_id": "u1", "username": "alice", "content": "你好", "created_at": "2026-12-17T10:00:00.000Z" }], "next_cursor": "12", "has_more": false }
 *
 * // 游标无效或同时提供 before/after (400)
 * { "error": "消息游标无效" }
 *
 * // 未登录 (401)
 * { "error": "未授权" }
 *
 * // 使用 PAT 或用户状态异常 (403)
 * { "error": "聊天室仅支持登录会话访问" }
 *
 * // 数据库异常 (500)
 * { "error": "获取聊天室消息失败" }
 */
export async function listMessages(request: Request, env: Env): Promise<Response> {
  const authError = requireChatSession(request)
  if (authError) return authError

  const url = new URL(request.url)
  const before = parseCursor(url.searchParams.get('before'))
  const after = parseCursor(url.searchParams.get('after'))
  if (before === null || after === null || (before !== undefined && after !== undefined)) {
    return jsonResponse({ error: '消息游标无效' }, 400)
  }

  const direction: CursorDirection =
    before !== undefined ? 'before' : after !== undefined ? 'after' : 'latest'
  const limit = normalizePositiveInt(
    url.searchParams.get('limit'),
    CHAT_DEFAULT_PAGE_SIZE,
    CHAT_MAX_PAGE_SIZE
  )
  const threshold = new Date(Date.now() - CHAT_MESSAGE_RETENTION_MS).toISOString()
  const db = withD1Retry(env.DB)

  try {
    let result: D1Result<ChatMessageRow>
    if (direction === 'before') {
      result = await db
        .prepare(
          `SELECT id, message_id, user_id, username, content, created_at
             FROM chat_messages
            WHERE created_at >= ? AND id < ?
            ORDER BY id DESC LIMIT ?`
        )
        .bind(threshold, before, limit + 1)
        .all<ChatMessageRow>()
    } else if (direction === 'after') {
      result = await db
        .prepare(
          `SELECT id, message_id, user_id, username, content, created_at
             FROM chat_messages
            WHERE created_at >= ? AND id > ?
            ORDER BY id ASC LIMIT ?`
        )
        .bind(threshold, after, limit + 1)
        .all<ChatMessageRow>()
    } else {
      result = await db
        .prepare(
          `SELECT id, message_id, user_id, username, content, created_at
             FROM chat_messages
            WHERE created_at >= ?
            ORDER BY id DESC LIMIT ?`
        )
        .bind(threshold, limit + 1)
        .all<ChatMessageRow>()
    }

    const rows = result.results || []
    const hasMore = rows.length > limit
    const selected = rows.slice(0, limit)
    if (direction !== 'after') selected.reverse()
    const messages = selected.map(toChatMessage)
    const nextCursor = messages.length
      ? direction === 'after'
        ? messages[messages.length - 1].id
        : messages[0].id
      : null

    return jsonResponse({ messages, next_cursor: nextCursor, has_more: hasMore })
  } catch {
    return jsonResponse({ error: '获取聊天室消息失败' }, 500)
  }
}

/**
 * 建立已登录用户的全局聊天室 WebSocket 连接。
 *
 * @route GET /api/chat/ws
 * @param request - WebSocket Upgrade 请求，需要同源 Origin 和有效登录会话，不支持 PAT
 * @param env - Cloudflare Workers 环境变量
 * @returns WebSocket Upgrade 响应，成功时状态码为 101
 *
 * @example
 * // 成功响应 (101)
 * // WebSocket 已升级，后续由 ChatRoom 广播消息
 *
 * // 跨源或缺少 Origin (403)
 * { "error": "跨源聊天室连接被拒绝" }
 *
 * // 未登录 (401)
 * { "error": "未授权" }
 *
 * // 使用 PAT 或请求类型无效 (403)
 * { "error": "聊天室仅支持登录会话访问" }
 *
 * // 尚未配置 Durable Object (503)
 * { "error": "聊天室暂不可用" }
 */
export async function connectWebSocket(request: Request, env: Env): Promise<Response> {
  const authError = requireChatSession(request)
  if (authError) return authError
  if (!hasAllowedWebSocketOrigin(request)) {
    return jsonResponse({ error: '跨源聊天室连接被拒绝' }, 403)
  }
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return jsonResponse({ error: '请求类型无效' }, 403)
  }
  if (!env.CHAT_ROOM) {
    logStructured('error', 'chat.websocket_unavailable', { reason: 'binding_missing' })
    return jsonResponse({ error: '聊天室暂不可用' }, 503)
  }

  const user = getUser(request)
  const sessionId = getSessionId(request)
  if (!user || !sessionId) return jsonResponse({ error: '未授权' }, 401)
  const headers = new Headers(request.headers)
  headers.set('X-Flares3-Chat-User-Id', user.id)
  headers.set('X-Flares3-Chat-Username', user.username)
  headers.set('X-Flares3-Chat-Session-Id', sessionId)
  const internalRequest = new Request(request, { headers })
  return env.CHAT_ROOM.getByName('global').fetch(internalRequest)
}
