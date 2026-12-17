<script setup>
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
} from 'vue'
import { useI18n } from 'vue-i18n'
import { MessageCircle, Send, Wifi, WifiOff } from 'lucide-vue-next'
import AppLayout from '../components/layout/AppLayout.vue'
import { useAuthStore } from '../stores/auth'
import api from '../services/api'

const PAGE_SIZE = 50
const MAX_MESSAGE_LENGTH = 2000
const { t, locale } = useI18n({ useScope: 'global' })
const authStore = useAuthStore()
const messages = ref([])
const messageList = ref(null)
const draft = ref('')
const connectionStatus = ref('connecting')
const initialLoading = ref(true)
const loadingOlder = ref(false)
const historyError = ref(false)
const hasOlderMessages = ref(false)
const sendError = ref('')
const sending = ref(false)
const messageCount = computed(() => Array.from(draft.value).length)
const canSend = computed(
  () =>
    Boolean(draft.value.trim()) &&
    messageCount.value <= MAX_MESSAGE_LENGTH &&
    connectionStatus.value === 'connected' &&
    !sending.value
)

let socket = null
let reconnectTimer = null
let reconnectAttempt = 0
let pageActive = false
let loadedOnce = false
let pendingMessageRequestId = null
let pendingMessageContent = ''

function latestMessageId() {
  return messages.value.length ? messages.value[messages.value.length - 1].id : null
}

function sortMessages(items) {
  return [...items].sort((left, right) => Number(left.id) - Number(right.id))
}

function mergeMessages(items) {
  if (!Array.isArray(items) || !items.length) return
  const byId = new Map(messages.value.map((message) => [message.message_id, message]))
  for (const message of items) {
    if (message?.message_id) byId.set(message.message_id, message)
  }
  messages.value = sortMessages([...byId.values()])
}

function isNearBottom() {
  const element = messageList.value
  if (!element) return true
  return element.scrollHeight - element.scrollTop - element.clientHeight < 96
}

async function scrollToBottom(behavior = 'auto') {
  await nextTick()
  if (messageList.value) {
    messageList.value.scrollTo({ top: messageList.value.scrollHeight, behavior })
  }
}

async function loadLatestMessages() {
  historyError.value = false
  try {
    const result = await api.listChatMessages({ limit: PAGE_SIZE })
    messages.value = sortMessages(result.messages || [])
    hasOlderMessages.value = Boolean(result.has_more)
    loadedOnce = true
    await scrollToBottom()
  } catch {
    historyError.value = true
  } finally {
    initialLoading.value = false
  }
}

async function loadMessagesAfterCursor() {
  historyError.value = false
  let cursor = latestMessageId()
  if (!cursor) {
    await loadLatestMessages()
    return
  }

  let keepReading = true
  while (keepReading && pageActive) {
    const result = await api.listChatMessages({ after: cursor, limit: 100 })
    const newMessages = result.messages || []
    if (!newMessages.length) break
    mergeMessages(newMessages)
    cursor = newMessages[newMessages.length - 1].id
    keepReading = Boolean(result.has_more)
  }
}

async function loadOlderMessages() {
  if (loadingOlder.value || !hasOlderMessages.value || !messages.value.length) return
  const element = messageList.value
  const previousHeight = element?.scrollHeight || 0
  const previousTop = element?.scrollTop || 0
  loadingOlder.value = true
  historyError.value = false
  try {
    const result = await api.listChatMessages({
      before: messages.value[0].id,
      limit: PAGE_SIZE,
    })
    mergeMessages(result.messages || [])
    hasOlderMessages.value = Boolean(result.has_more)
    await nextTick()
    if (element) element.scrollTop = previousTop + element.scrollHeight - previousHeight
  } catch {
    historyError.value = true
  } finally {
    loadingOlder.value = false
  }
}

function resolveMessageError(code) {
  const key = `chat.errors.${code}`
  return t(key) === key ? t('chat.errors.default') : t(key)
}

function scheduleReconnect() {
  if (!pageActive || reconnectTimer) return
  const delay = Math.min(30_000, 500 * 2 ** Math.min(reconnectAttempt, 6))
  reconnectAttempt += 1
  connectionStatus.value = 'reconnecting'
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null
    connectSocket()
  }, delay)
}

function connectSocket() {
  if (!pageActive || socket) return
  connectionStatus.value = reconnectAttempt ? 'reconnecting' : 'connecting'
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const currentSocket = new WebSocket(`${protocol}//${window.location.host}/api/chat/ws`)
  socket = currentSocket

  currentSocket.addEventListener('open', async () => {
    if (socket !== currentSocket) return
    try {
      await loadMessagesAfterCursor()
    } catch {
      historyError.value = true
    }
    if (socket !== currentSocket || !pageActive) return
    reconnectAttempt = 0
    connectionStatus.value = 'connected'
  })

  currentSocket.addEventListener('message', (event) => {
    if (socket !== currentSocket || typeof event.data !== 'string') return
    try {
      const payload = JSON.parse(event.data)
      if (payload.type === 'message.created' && payload.message) {
        const shouldStick = isNearBottom()
        mergeMessages([payload.message])
        if (
          payload.request_id &&
          payload.request_id === pendingMessageRequestId &&
          payload.message.user_id === authStore.user?.id
        ) {
          if (draft.value === pendingMessageContent) draft.value = ''
          pendingMessageRequestId = null
          pendingMessageContent = ''
          sending.value = false
        }
        if (shouldStick) void scrollToBottom('smooth')
      } else if (payload.type === 'error') {
        if (!payload.request_id || payload.request_id === pendingMessageRequestId) {
          sendError.value = resolveMessageError(payload.code)
          pendingMessageRequestId = null
          pendingMessageContent = ''
          sending.value = false
        }
      }
    } catch {
      // Ignore malformed frames. The server validates and emits JSON messages.
    }
  })

  currentSocket.addEventListener('error', () => {
    if (socket === currentSocket) connectionStatus.value = 'disconnected'
  })

  currentSocket.addEventListener('close', () => {
    if (socket !== currentSocket) return
    socket = null
    sending.value = false
    pendingMessageRequestId = null
    pendingMessageContent = ''
    void api.getAuthStatus().catch(() => {})
    scheduleReconnect()
  })
}

async function activatePage() {
  if (pageActive) return
  pageActive = true
  if (!loadedOnce) await loadLatestMessages()
  if (pageActive) connectSocket()
}

function deactivatePage() {
  pageActive = false
  connectionStatus.value = 'disconnected'
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (socket) {
    const oldSocket = socket
    socket = null
    oldSocket.close(1000, 'Chat page deactivated')
  }
}

function handleComposerKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void sendMessage()
  }
}

async function sendMessage() {
  const content = draft.value.trim()
  if (!content || !canSend.value) return
  if (Array.from(content).length > MAX_MESSAGE_LENGTH) {
    sendError.value = resolveMessageError('chat_message_too_long')
    return
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    sendError.value = t('chat.reconnecting')
    return
  }

  sendError.value = ''
  sending.value = true
  pendingMessageRequestId = crypto.randomUUID()
  pendingMessageContent = content
  try {
    socket.send(
      JSON.stringify({ type: 'message.send', content, request_id: pendingMessageRequestId })
    )
  } catch {
    sending.value = false
    pendingMessageRequestId = null
    pendingMessageContent = ''
    sendError.value = resolveMessageError('chat_message_failed')
  }
}

function formatTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale.value, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function statusLabel() {
  return t(`chat.${connectionStatus.value}`)
}

onMounted(() => void activatePage())
onActivated(() => void activatePage())
onDeactivated(deactivatePage)
onBeforeUnmount(deactivatePage)
</script>

<template>
  <AppLayout>
    <div class="chat-page">
      <header class="chat-header">
        <div class="chat-heading">
          <span class="chat-heading-icon" aria-hidden="true"><MessageCircle :size="22" /></span>
          <h1>{{ t('chat.title') }}</h1>
        </div>
        <div class="chat-connection" :class="`is-${connectionStatus}`" role="status">
          <Wifi v-if="connectionStatus === 'connected'" :size="16" />
          <WifiOff v-else :size="16" />
          <span>{{ statusLabel() }}</span>
        </div>
      </header>

      <section class="chat-panel" :aria-label="t('chat.title')">
        <div ref="messageList" class="chat-message-list" role="log" aria-live="polite">
          <div class="chat-history-control">
            <span v-if="historyError && messages.length" class="chat-load-error" role="alert">
              {{ t('chat.loadFailed') }}
            </span>
            <button
              v-if="hasOlderMessages"
              type="button"
              class="chat-load-older"
              :disabled="loadingOlder"
              @click="loadOlderMessages"
            >
              {{ loadingOlder ? t('chat.loading') : t('chat.loadOlder') }}
            </button>
          </div>

          <div v-if="initialLoading" class="chat-state">{{ t('chat.loading') }}</div>
          <div v-else-if="historyError && !messages.length" class="chat-state chat-state-error">
            {{ t('chat.loadFailed') }}
            <button type="button" class="chat-retry" @click="loadLatestMessages">
              {{ t('common.retry') }}
            </button>
          </div>
          <div v-else-if="!messages.length" class="chat-state">{{ t('chat.empty') }}</div>

          <article
            v-for="message in messages"
            :key="message.message_id"
            class="chat-message"
            :class="{ 'is-own-message': message.user_id === authStore.user?.id }"
          >
            <div class="chat-avatar" aria-hidden="true">
              {{
                String(message.username || '?')
                  .slice(0, 1)
                  .toUpperCase()
              }}
            </div>
            <div class="chat-message-body">
              <div class="chat-message-meta">
                <strong>{{ message.username }}</strong>
                <time :datetime="message.created_at">{{ formatTime(message.created_at) }}</time>
              </div>
              <p>{{ message.content }}</p>
            </div>
          </article>
        </div>

        <form class="chat-composer" @submit.prevent="sendMessage">
          <label class="sr-only" for="chat-message-input">{{ t('chat.placeholder') }}</label>
          <div class="chat-composer-row">
            <textarea
              id="chat-message-input"
              v-model="draft"
              rows="2"
              maxlength="4000"
              :placeholder="t('chat.placeholder')"
              @keydown="handleComposerKeydown"
              @input="sendError = ''"
            />
            <button class="chat-send-button" type="submit" :disabled="!canSend">
              <Send :size="16" />
              {{ t('chat.send') }}
            </button>
          </div>
          <p v-if="sendError" class="chat-send-error" role="alert">{{ sendError }}</p>
        </form>
      </section>
    </div>
  </AppLayout>
</template>

<style scoped>
.chat-page {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-lg);
  min-height: calc(100vh - 2 * var(--nb-space-lg, 24px));
  color: var(--nb-text, #1d232b);
}

.chat-header,
.chat-heading,
.chat-connection,
.chat-message,
.chat-message-meta {
  display: flex;
  align-items: center;
}

.chat-header {
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--nb-space-lg);
}

.chat-heading {
  gap: var(--nb-space-sm);
}

.chat-heading h1 {
  margin: 0;
  font-family: var(--nb-heading-font-family, var(--nb-font-mono));
  font-weight: var(--nb-heading-font-weight, 900);
  font-size: var(--nb-font-size-2xl);
  line-height: 1.2;
}

.chat-heading-icon {
  display: grid;
  width: 42px;
  height: 42px;
  place-items: center;
  border: 2px solid var(--nb-border, #20252b);
  border-radius: 12px;
  background: var(--nb-accent, #f9c846);
  box-shadow: 3px 3px 0 var(--nb-shadow, #20252b);
}

.chat-connection {
  flex: 0 0 auto;
  gap: 7px;
  padding: 7px 10px;
  border: 1px solid var(--nb-border, #d8dce2);
  border-radius: 999px;
  background: var(--nb-surface, #fff);
  color: var(--nb-text-muted, #737982);
  font-size: 0.82rem;
}

.chat-connection.is-connected {
  color: var(--nb-success, #16834b);
}

.chat-panel {
  display: flex;
  flex: 1 1 auto;
  min-height: min(68vh, 720px);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--nb-border, #d8dce2);
  border-radius: 16px;
  background: var(--nb-surface, #fff);
  box-shadow: 0 8px 28px rgb(27 35 45 / 7%);
}

.chat-message-list {
  display: flex;
  flex: 1 1 auto;
  min-height: 340px;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  padding: 18px clamp(12px, 3vw, 28px);
  overscroll-behavior: contain;
  scroll-behavior: smooth;
}

.chat-history-control {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 28px;
}

.chat-load-error {
  color: var(--nb-danger, #c23934);
  font-size: 0.78rem;
}

.chat-load-older,
.chat-retry {
  padding: 5px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--nb-primary, #2463eb);
  cursor: pointer;
  font: inherit;
}

.chat-load-older:disabled {
  cursor: wait;
  opacity: 0.65;
}

.chat-state {
  display: grid;
  flex: 1 1 auto;
  min-height: 200px;
  place-content: center;
  gap: 8px;
  color: var(--nb-text-muted, #737982);
  text-align: center;
}

.chat-state-error {
  color: var(--nb-danger, #c23934);
}

.chat-message {
  align-items: flex-start;
  gap: 11px;
  max-width: min(760px, 92%);
}

.chat-message.is-own-message {
  align-self: flex-end;
  flex-direction: row-reverse;
}

.chat-avatar {
  display: grid;
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 50%;
  background: var(--nb-avatar-bg, #e8edf5);
  color: var(--nb-text, #303640);
  font-weight: 700;
}

.chat-message-body {
  min-width: 0;
  padding: 10px 13px;
  border: 1px solid var(--nb-border, #e3e6eb);
  border-radius: 4px 14px 14px;
  background: var(--nb-message-bg, #f5f7fa);
}

.is-own-message .chat-message-body {
  border-radius: 14px 4px 14px 14px;
  background: var(--nb-own-message-bg, #eef5ff);
}

.chat-message-meta {
  gap: 10px;
  margin-bottom: 5px;
  font-size: 0.82rem;
}

.chat-message-meta strong {
  overflow: hidden;
  color: var(--nb-text, #303640);
  text-overflow: ellipsis;
}

.chat-message-meta time {
  flex: 0 0 auto;
  color: var(--nb-text-muted, #737982);
  font-size: 0.75rem;
}

.chat-message-body p {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  line-height: 1.55;
}

.chat-composer {
  flex: 0 0 auto;
  padding: 12px clamp(12px, 3vw, 28px) 14px;
  border-top: 1px solid var(--nb-border, #e3e6eb);
}

.chat-composer-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 12px;
}

.chat-composer textarea {
  display: block;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  min-height: 62px;
  resize: vertical;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1.5;
}

.chat-composer textarea:disabled {
  cursor: not-allowed;
}

.chat-send-button {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: 9px;
  background: var(--nb-primary, #2463eb);
  color: white;
  cursor: pointer;
  font: inherit;
  font-weight: 650;
}

.chat-send-button:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

.chat-send-error {
  margin: 8px 0 0;
  color: var(--nb-danger, #c23934);
  font-size: 0.84rem;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (max-width: 768px) {
  .chat-page {
    min-height: calc(100dvh - 120px);
    gap: 10px;
  }

  .chat-header {
    align-items: flex-start;
  }

  .chat-connection {
    gap: 5px;
    padding: 6px 8px;
    font-size: 0.72rem;
  }

  .chat-panel {
    min-height: calc(100dvh - 235px);
    border-radius: 12px;
  }

  .chat-message-list {
    min-height: 260px;
    padding: 12px;
  }

  .chat-message {
    max-width: 100%;
  }
}
</style>
