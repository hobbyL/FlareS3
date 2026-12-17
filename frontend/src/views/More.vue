<template>
  <AppLayout max-width="960px">
    <div class="more-page">
      <header class="more-header">
        <div class="more-title-group">
          <h1 class="more-title">{{ t('more.title') }}</h1>
          <p class="more-subtitle">{{ t('more.subtitle') }}</p>
        </div>
      </header>

      <section class="more-grid">
        <Card class="more-card more-search-card">
          <template #header>{{ t('search.entry') }}</template>
          <GlobalSearch>
            <template #trigger="{ open }">
              <Button type="default" size="small" block @click="open">
                <Search :size="18" />
                {{ t('search.placeholder') }}
              </Button>
            </template>
          </GlobalSearch>
        </Card>

        <Card class="more-card">
          <template #header>{{ t('more.sections.account') }}</template>

          <div class="account-summary">
            <div class="account-avatar">{{ accountInitial }}</div>

            <div class="account-meta">
              <div class="account-name">{{ authStore.user?.username || 'User' }}</div>
              <div class="account-role">{{ userRoleLabel || '-' }}</div>
            </div>
          </div>

          <div class="kv-list">
            <div class="kv-row">
              <span class="kv-label">{{ t('more.account.username') }}</span>
              <span class="kv-value">{{ authStore.user?.username || '-' }}</span>
            </div>
            <div class="kv-row">
              <span class="kv-label">{{ t('more.account.role') }}</span>
              <span class="kv-value">{{ userRoleLabel || '-' }}</span>
            </div>
          </div>

          <div class="password-divider" />

          <form class="password-form" @submit.prevent="handleChangePassword">
            <p class="password-form-title">{{ t('more.password.sectionTitle') }}</p>
            <FormItem :label="t('more.password.currentPlaceholder')">
              <Input
                v-model="passwordForm.currentPassword"
                type="password"
                :placeholder="t('more.password.currentPlaceholder')"
                @keyup.enter="handleChangePassword"
              />
            </FormItem>
            <FormItem :label="t('more.password.newPlaceholder')">
              <Input
                v-model="passwordForm.newPassword"
                type="password"
                :placeholder="t('more.password.newPlaceholder')"
                @keyup.enter="handleChangePassword"
              />
            </FormItem>
            <FormItem :label="t('more.password.confirmPlaceholder')">
              <Input
                v-model="passwordForm.confirmPassword"
                type="password"
                :placeholder="t('more.password.confirmPlaceholder')"
                @keyup.enter="handleChangePassword"
              />
            </FormItem>
            <Button
              type="primary"
              size="small"
              block
              :loading="changing"
              @click="handleChangePassword"
            >
              {{ t('more.password.submit') }}
            </Button>
          </form>
        </Card>

        <Card class="more-card">
          <template #header>
            <div class="more-card-heading">
              <span>{{ t('more.usage.sectionTitle') }}</span>
              <span class="usage-scope">{{ usageScopeLabel }}</span>
            </div>
          </template>

          <div class="usage-metrics">
            <div class="usage-metric">
              <div class="usage-label">{{ t('more.usage.usedSpace') }}</div>
              <div class="usage-value">{{ usage ? usage.usedSpaceFormatted : '-' }}</div>
            </div>
            <div class="usage-metric">
              <div class="usage-label">{{ t('more.usage.totalSpace') }}</div>
              <div class="usage-value">{{ usage ? usage.totalSpaceFormatted : '-' }}</div>
            </div>
            <div class="usage-metric">
              <div class="usage-label">{{ t('more.usage.fileCount') }}</div>
              <div class="usage-value">{{ usage ? usage.fileCount : '-' }}</div>
            </div>
          </div>

          <Progress
            :percentage="usagePercentClamped"
            :color="usageColor"
            :height="10"
            :show-indicator="false"
          />
          <p class="usage-scope">
            {{ t(authStore.isAdmin ? 'more.usage.globalHint' : 'more.usage.userHint') }}
          </p>

          <div v-if="usageError" class="usage-retry">
            <Button type="default" size="small" @click="loadUsage">
              {{ t('more.usage.retry') }}
            </Button>
          </div>
        </Card>

        <Card class="more-card">
          <template #header>{{ t('more.sections.appearance') }}</template>

          <div class="action-list">
            <Button
              type="default"
              size="small"
              block
              :aria-label="themeTitle"
              @click="handleToggleTheme"
            >
              {{ themeLabel }}
            </Button>
            <Button type="default" size="small" block @click="handleCycleUiTheme">
              {{ uiThemeLabel }}
            </Button>
            <Button
              type="default"
              size="small"
              block
              :aria-label="languageLabel"
              @click="handleToggleLocale"
            >
              {{ languageLabel }}
            </Button>
          </div>
        </Card>

        <Card class="more-card">
          <template #header>{{ t('more.sections.session') }}</template>

          <div v-if="sessionsLoading" class="session-state">{{ t('common.loading') }}</div>
          <div v-else-if="sessionsError" class="session-state">
            {{ t('more.sessions.loadFailed') }}
            <Button type="ghost" size="small" @click="loadSessions">
              {{ t('more.usage.retry') }}
            </Button>
          </div>
          <div v-else-if="!sessions.length" class="session-state">
            {{ t('more.sessions.empty') }}
          </div>
          <ul v-else class="session-list">
            <li v-for="item in sessionViews" :key="item.id" class="session-item">
              <div class="session-main">
                <div class="session-device">
                  <span class="session-device-name">{{ item.device }}</span>
                  <span class="session-browser">{{ item.browser }}</span>
                  <Tag v-if="item.is_current" type="success" size="small">
                    {{ t('more.sessions.currentTag') }}
                  </Tag>
                </div>
                <div class="session-meta">
                  <span>{{ item.ip || '-' }}</span>
                  <span>{{ t('more.sessions.loginAt', { time: item.createdAtLabel }) }}</span>
                </div>
              </div>
              <Button
                v-if="!item.is_current"
                type="ghost"
                size="small"
                :loading="revokingId === item.id"
                :disabled="sessionActionPending"
                @click="handleRevoke(item.id)"
              >
                {{ t('more.sessions.revoke') }}
              </Button>
            </li>
          </ul>

          <div class="action-list">
            <Button
              type="default"
              size="small"
              block
              :loading="revokingOthers"
              :disabled="sessionActionPending || !otherSessionCount"
              @click="showRevokeOthersModal = true"
            >
              {{ t('more.sessions.revokeOthers') }}
            </Button>
            <Button type="danger" size="small" block @click="openLogoutConfirm">
              {{ t('more.actions.logout') }}
            </Button>
            <Button
              type="danger"
              size="small"
              block
              :disabled="sessionActionPending"
              @click="showRevokeAllModal = true"
            >
              {{ t('more.sessions.revokeAll') }}
            </Button>
          </div>
        </Card>

        <Card class="more-card more-tokens-card">
          <template #header>{{ t('more.tokens.sectionTitle') }}</template>

          <p class="more-tokens-description">{{ t('more.tokens.description') }}</p>

          <form class="token-form" @submit.prevent="handleCreateToken">
            <Input
              v-model="tokenForm.name"
              :placeholder="t('more.tokens.namePlaceholder')"
              @keyup.enter="handleCreateToken"
            />
            <Input
              v-model="tokenForm.expiresIn"
              type="number"
              min="0"
              :placeholder="t('more.tokens.expiresPlaceholder')"
            />
            <Button type="primary" size="small" :loading="creatingToken" @click="handleCreateToken">
              {{ t('more.tokens.create') }}
            </Button>
          </form>

          <div v-if="tokensLoading" class="session-state">{{ t('common.loading') }}</div>
          <div v-else-if="tokensError" class="session-state">
            {{ t('more.tokens.loadFailed') }}
            <Button type="ghost" size="small" @click="loadTokens">
              {{ t('more.usage.retry') }}
            </Button>
          </div>
          <div v-else-if="!tokens.length" class="session-state">
            {{ t('more.tokens.empty') }}
          </div>
          <ul v-else class="token-list">
            <li v-for="item in tokenViews" :key="item.id" class="token-item">
              <div class="token-main">
                <div class="token-name-row">
                  <span class="token-name">{{ item.name }}</span>
                  <Tag :type="item.statusType" size="small">{{ item.statusLabel }}</Tag>
                </div>
                <div class="token-meta">
                  <span>{{ t('more.tokens.createdAt', { time: item.createdAtLabel }) }}</span>
                  <span>{{ item.lastUsedLabel }}</span>
                  <span>{{ item.expiresLabel }}</span>
                </div>
              </div>
              <Button
                v-if="item.canRevoke"
                type="ghost"
                size="small"
                :loading="revokingTokenId === item.id"
                :disabled="Boolean(revokingTokenId)"
                @click="openRevokeToken(item.id)"
              >
                {{ t('more.tokens.revoke') }}
              </Button>
            </li>
          </ul>
        </Card>

        <Card class="more-card more-admin-card">
          <template #header>
            <div class="more-card-heading">
              <span>{{ t('more.sections.admin') }}</span>
              <span v-if="authStore.isAdmin" class="more-admin-hint">{{
                t('more.adminHint')
              }}</span>
            </div>
          </template>

          <p class="more-admin-description">{{ t('more.adminDescription') }}</p>

          <div v-if="adminItems.length" class="admin-link-list">
            <button
              v-for="item in adminItems"
              :key="item.key"
              type="button"
              class="admin-link"
              @click="navigate(item.path)"
            >
              <div class="admin-link-main">
                <span class="admin-link-icon">
                  <component :is="resolveAdminIcon(item.icon)" :size="18" />
                </span>
                <span class="admin-link-label">{{ item.label }}</span>
              </div>
              <span class="admin-link-action">{{ t('more.actions.open') }}</span>
            </button>
          </div>

          <div v-else class="admin-empty">{{ t('more.emptyAdmin') }}</div>
        </Card>
      </section>
    </div>

    <LogoutConfirmModal
      v-model:show="logoutConfirmVisible"
      :loading="logoutSubmitting"
      @confirm="confirmLogout"
    />

    <Modal
      :show="showRevokeOthersModal"
      :title="t('more.sessions.revokeOthersTitle')"
      width="420px"
      @update:show="handleRevokeOthersModalUpdate"
    >
      <p class="session-confirm-text">{{ t('more.sessions.confirmRevokeOthers') }}</p>
      <template #footer>
        <Button type="default" :disabled="revokingOthers" @click="showRevokeOthersModal = false">
          {{ t('common.cancel') }}
        </Button>
        <Button type="danger" :loading="revokingOthers" @click="handleRevokeOthers">
          {{ t('more.sessions.revokeOthers') }}
        </Button>
      </template>
    </Modal>

    <Modal
      :show="showRevokeAllModal"
      :title="t('more.sessions.revokeAllTitle')"
      width="420px"
      @update:show="showRevokeAllModal = $event"
    >
      <p>{{ t('more.sessions.confirmRevokeAll') }}</p>
      <template #footer>
        <Button :disabled="revokingAll" @click="showRevokeAllModal = false">{{
          t('common.cancel')
        }}</Button>
        <Button type="danger" :loading="revokingAll" @click="handleRevokeAll">{{
          t('more.sessions.revokeAll')
        }}</Button>
      </template>
    </Modal>
    <Modal
      :show="createdTokenVisible"
      :title="t('more.tokens.createdTitle')"
      width="480px"
      @update:show="handleCreatedTokenModalUpdate"
    >
      <p class="token-created-hint">{{ t('more.tokens.createdHint') }}</p>
      <div class="token-plaintext-row">
        <code class="token-plaintext">{{ createdTokenPlaintext }}</code>
        <Button type="default" size="small" @click="copyCreatedToken">
          {{ t('more.tokens.copy') }}
        </Button>
      </div>
      <template #footer>
        <Button type="primary" @click="closeCreatedToken">{{ t('more.tokens.close') }}</Button>
      </template>
    </Modal>

    <Modal
      :show="revokeTokenVisible"
      :title="t('more.tokens.revokeTitle')"
      width="420px"
      @update:show="handleRevokeTokenModalUpdate"
    >
      <p class="session-confirm-text">{{ t('more.tokens.confirmRevoke') }}</p>
      <template #footer>
        <Button
          type="default"
          :disabled="Boolean(revokingTokenId)"
          @click="revokeTokenVisible = false"
        >
          {{ t('common.cancel') }}
        </Button>
        <Button type="danger" :loading="Boolean(revokingTokenId)" @click="confirmRevokeToken">
          {{ t('more.tokens.revoke') }}
        </Button>
      </template>
    </Modal>
  </AppLayout>
</template>

<script setup>
import { computed, onMounted, onDeactivated, ref } from 'vue'
import { HardDrive, History, LayoutDashboard, Search, Settings, Users } from 'lucide-vue-next'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import LogoutConfirmModal from '../components/auth/LogoutConfirmModal.vue'
import AppLayout from '../components/layout/AppLayout.vue'
import GlobalSearch from '../components/layout/GlobalSearch.vue'
import Button from '../components/ui/button/Button.vue'
import Card from '../components/ui/card/Card.vue'
import FormItem from '../components/ui/form-item/FormItem.vue'
import Input from '../components/ui/input/Input.vue'
import Modal from '../components/ui/modal/Modal.vue'
import Progress from '../components/ui/progress/Progress.vue'
import Tag from '../components/ui/tag/Tag.vue'
import { useLogoutConfirm } from '../composables/useLogoutConfirm.js'
import { useMessage } from '../composables/useMessage.js'
import { useRefreshOnActivated } from '../composables/useRefreshOnActivated'
import { toggleLocale } from '../locales'
import api from '../services/api.js'
import { useAuthStore } from '../stores/auth'
import { useThemeStore } from '../stores/theme'
import { buildMorePageAdminItems } from '../utils/navigation.js'
import { describeUserAgent } from '../utils/sessionDevice.js'

const router = useRouter()
const authStore = useAuthStore()
const themeStore = useThemeStore()
const { t, locale } = useI18n({ useScope: 'global' })
const message = useMessage()

const adminIconMap = {
  chart: LayoutDashboard,
  mount: HardDrive,
  users: Users,
  audit: History,
  settings: Settings,
}

const adminItems = computed(() => buildMorePageAdminItems({ isAdmin: authStore.isAdmin, t }))

const accountInitial = computed(() =>
  String(authStore.user?.username || 'U')
    .slice(0, 1)
    .toUpperCase()
)
const userRoleLabel = computed(() => {
  const role = authStore.user?.role
  if (role === 'admin') return t('role.admin')
  if (role === 'user') return t('role.user')
  return role ? String(role) : ''
})

const themeLabel = computed(() => {
  const label = themeStore.isDark ? t('common.dark') : t('common.light')
  return t('common.themeWithValue', { value: label })
})

const themeTitle = computed(() =>
  themeStore.isDark ? t('sidebar.switchToLight') : t('sidebar.switchToDark')
)

const languageLabel = computed(() =>
  t('common.languageWithValue', {
    value: t(`languageName.${locale.value}`),
  })
)

const uiThemeLabel = computed(() =>
  t('more.uiThemeLabel', {
    value: themeStore.currentUiTheme?.label || '-',
  })
)

const resolveAdminIcon = (icon) => adminIconMap[icon] || Settings

const navigate = (path) => {
  router.push(path)
}

const handleToggleTheme = () => {
  themeStore.toggle()
}

const handleCycleUiTheme = () => {
  const themes = themeStore.availableUiThemes
  if (!themes.length) {
    return
  }

  const currentIndex = themes.findIndex((item) => item.id === themeStore.uiTheme)
  const nextTheme = themes[(currentIndex + 1 + themes.length) % themes.length]
  if (nextTheme?.id) {
    themeStore.setUiTheme(nextTheme.id)
  }
}

const handleToggleLocale = () => {
  toggleLocale()
}

// ── 修改密码 ──
const passwordForm = ref({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
})
const changing = ref(false)

const handleChangePassword = async () => {
  // 提交进行中直接忽略重复触发（回车 + 按钮点击可能同时发生）
  if (changing.value) return

  const { currentPassword, newPassword, confirmPassword } = passwordForm.value
  if (!currentPassword || !newPassword || !confirmPassword) {
    message.error(t('more.password.required'))
    return
  }
  if (newPassword.length < 8) {
    message.error(t('more.password.minLength'))
    return
  }
  if (new TextEncoder().encode(newPassword).byteLength > 72) {
    message.error(t('more.password.maxBytes'))
    return
  }
  if (newPassword !== confirmPassword) {
    message.error(t('more.password.mismatch'))
    return
  }
  if (newPassword === currentPassword) {
    message.error(t('more.password.sameAsCurrent'))
    return
  }

  try {
    changing.value = true
    await api.changePassword({
      current_password: currentPassword,
      new_password: newPassword,
    })
    // 服务端已删除全部会话，本端立即登出跳登录页，避免依赖 401 拦截器被动触发
    message.success(t('more.password.changed'))
    await authStore.logout()
    await router.push('/login')
  } catch (error) {
    // 错误提示已由 api 拦截器统一呈现（400 透传后端消息，其余走 errors.* 兜底）
  } finally {
    changing.value = false
  }
}

// ── 存储用量 ──
const usage = ref(null)
const usageError = ref(false)
const usageLoading = ref(false)
const usageLoadedOnce = ref(false)

const usageScopeLabel = computed(() =>
  authStore.isAdmin ? t('more.usage.globalScope') : t('more.usage.userScope')
)

const usagePercentClamped = computed(() => {
  const value = Number(usage.value?.usagePercent)
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(100, value)
})

const usageColor = computed(() => {
  const value = usagePercentClamped.value
  if (value > 90) return 'var(--nb-danger)'
  if (value > 70) return 'var(--nb-warning)'
  return 'var(--nb-success)'
})

const loadUsage = async () => {
  usageLoading.value = true
  try {
    usageError.value = false
    usage.value = await api.getStats()
  } catch (error) {
    // 用量拉取失败不阻塞页面其余区块，显示「-」占位 + 重试入口
    usageError.value = true
  } finally {
    usageLoading.value = false
    usageLoadedOnce.value = true
  }
}

onMounted(() => {
  loadUsage()
  loadSessions()
  loadTokens()
})

// ── 活跃会话 ──
const sessions = ref([])
const sessionsLoading = ref(false)
const sessionsLoadedOnce = ref(false)
const sessionsError = ref(false)
const revokingId = ref('')
const revokingOthers = ref(false)
const showRevokeOthersModal = ref(false)
const showRevokeAllModal = ref(false)
const revokingAll = ref(false)

const sessionActionPending = computed(
  () => Boolean(revokingId.value) || revokingOthers.value || revokingAll.value
)
const otherSessionCount = computed(() => sessions.value.filter((item) => !item.is_current).length)

const formatSessionTime = (value) => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return new Intl.DateTimeFormat(locale.value, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

const sessionViews = computed(() =>
  sessions.value.map((item) => {
    const { device, browser } = describeUserAgent(item.user_agent)
    return {
      id: item.id,
      ip: item.ip,
      is_current: Number(item.is_current) === 1,
      device: device || t('more.sessions.deviceUnknown'),
      browser: browser || t('more.sessions.browserUnknown'),
      createdAtLabel: formatSessionTime(item.created_at),
    }
  })
)

const loadSessions = async () => {
  sessionsLoading.value = true
  try {
    sessionsError.value = false
    const result = await api.listSessions()
    sessions.value = result.sessions || []
  } catch (error) {
    // 会话列表失败不阻塞页面其余区块，显示重试入口
    sessionsError.value = true
  } finally {
    sessionsLoading.value = false
    sessionsLoadedOnce.value = true
  }
}

const handleRevoke = async (sessionId) => {
  if (!sessionId || sessionActionPending.value) return
  revokingId.value = sessionId
  try {
    await api.revokeSession(sessionId)
    message.success(t('more.sessions.revokeSuccess'))
    await loadSessions()
  } catch (error) {
    message.error(error.response?.data?.error || t('more.sessions.revokeFailed'))
  } finally {
    revokingId.value = ''
  }
}

const handleRevokeOthersModalUpdate = (nextValue) => {
  if (revokingOthers.value) return
  if (!nextValue) showRevokeOthersModal.value = false
}

const handleRevokeOthers = async () => {
  if (revokingOthers.value) return
  revokingOthers.value = true
  try {
    const result = await api.revokeOtherSessions()
    const revoked = Number(result?.revoked || 0)
    message.success(t('more.sessions.revokeOthersSuccess', { count: revoked }))
    showRevokeOthersModal.value = false
    await loadSessions()
  } catch (error) {
    message.error(error.response?.data?.error || t('more.sessions.revokeOthersFailed'))
  } finally {
    revokingOthers.value = false
  }
}

// ── API Token ──
const handleRevokeAll = async () => {
  if (revokingAll.value) return
  revokingAll.value = true
  try {
    await api.revokeAllCredentials()
    authStore.logoutLocal()
    await router.push('/login')
  } catch (error) {
    message.error(error.response?.data?.error || t('more.sessions.revokeFailed'))
  } finally {
    revokingAll.value = false
  }
}

const tokens = ref([])
const tokensLoading = ref(false)
const tokensLoadedOnce = ref(false)
const tokensError = ref(false)
const tokenForm = ref({ name: '', expiresIn: '' })
const creatingToken = ref(false)
const createdTokenPlaintext = ref('')
const createdTokenVisible = ref(false)
const revokeTokenVisible = ref(false)
const revokeTokenPendingId = ref('')
const revokingTokenId = ref('')

const tokenStatusTypeMap = { active: 'success', expired: 'warning', revoked: 'default' }

const tokenViews = computed(() =>
  tokens.value.map((item) => ({
    id: item.id,
    name: item.name,
    statusType: tokenStatusTypeMap[item.status] || 'default',
    statusLabel: t(`more.tokens.status.${item.status}`),
    canRevoke: item.status !== 'revoked',
    createdAtLabel: formatSessionTime(item.created_at),
    lastUsedLabel: item.last_used_at
      ? t('more.tokens.lastUsedAt', { time: formatSessionTime(item.last_used_at) })
      : t('more.tokens.lastUsedNever'),
    expiresLabel: item.expires_at
      ? t('more.tokens.expiresAt', { time: formatSessionTime(item.expires_at) })
      : t('more.tokens.neverExpires'),
  }))
)

const loadTokens = async () => {
  tokensLoading.value = true
  try {
    tokensError.value = false
    const result = await api.listTokens()
    tokens.value = result.tokens || []
  } catch (error) {
    // 令牌列表失败不阻塞页面其余区块，显示重试入口
    tokensError.value = true
  } finally {
    tokensLoading.value = false
    tokensLoadedOnce.value = true
  }
}

const handleCreateToken = async () => {
  if (creatingToken.value) return
  const name = String(tokenForm.value.name || '').trim()
  if (!name) {
    message.error(t('more.tokens.nameRequired'))
    return
  }
  const rawExpires = Number(tokenForm.value.expiresIn)
  const payload = { name }
  if (Number.isFinite(rawExpires) && rawExpires > 0) {
    payload.expires_in = Math.floor(rawExpires)
  }
  creatingToken.value = true
  try {
    const result = await api.createToken(payload)
    createdTokenPlaintext.value = result.token || ''
    createdTokenVisible.value = true
    tokenForm.value = { name: '', expiresIn: '' }
    message.success(t('more.tokens.createSuccess'))
    await loadTokens()
  } catch (error) {
    message.error(error.response?.data?.error || t('more.tokens.createFailed'))
  } finally {
    creatingToken.value = false
  }
}

const copyCreatedToken = async () => {
  const value = createdTokenPlaintext.value
  if (!value) return
  try {
    await navigator.clipboard?.writeText(value)
    message.success(t('more.tokens.copied'))
  } catch (error) {
    message.error(t('more.tokens.copyFailed'))
  }
}

const closeCreatedToken = () => {
  createdTokenVisible.value = false
  createdTokenPlaintext.value = ''
}

const handleCreatedTokenModalUpdate = (nextValue) => {
  if (!nextValue) closeCreatedToken()
}

const openRevokeToken = (tokenId) => {
  if (!tokenId || revokingTokenId.value) return
  revokeTokenPendingId.value = tokenId
  revokeTokenVisible.value = true
}

const handleRevokeTokenModalUpdate = (nextValue) => {
  if (revokingTokenId.value) return
  if (!nextValue) revokeTokenVisible.value = false
}

const confirmRevokeToken = async () => {
  const tokenId = revokeTokenPendingId.value
  if (!tokenId || revokingTokenId.value) return
  revokingTokenId.value = tokenId
  try {
    await api.revokeToken(tokenId)
    message.success(t('more.tokens.revokeSuccess'))
    revokeTokenVisible.value = false
    revokeTokenPendingId.value = ''
    await loadTokens()
  } catch (error) {
    message.error(error.response?.data?.error || t('more.tokens.revokeFailed'))
  } finally {
    revokingTokenId.value = ''
  }
}

useRefreshOnActivated({
  isLoaded: () => usageLoadedOnce.value && sessionsLoadedOnce.value && tokensLoadedOnce.value,
  isLoading: () => usageLoading.value || sessionsLoading.value || tokensLoading.value,
  refresh: () => Promise.all([loadUsage(), loadSessions(), loadTokens()]),
})

onDeactivated(() => {
  passwordForm.value = { currentPassword: '', newPassword: '', confirmPassword: '' }
  showRevokeOthersModal.value = false
  showRevokeAllModal.value = false
  closeCreatedToken()
  revokeTokenVisible.value = false
  revokeTokenPendingId.value = ''
})

const { logoutConfirmVisible, logoutSubmitting, openLogoutConfirm, confirmLogout } =
  useLogoutConfirm()
</script>

<style scoped>
.more-page {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-lg);
}

.more-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--nb-space-lg);
}

.more-title-group {
  min-width: 0;
}

.more-title {
  margin: 0;
  font-family: var(--nb-heading-font-family, var(--nb-font-mono));
  font-weight: var(--nb-heading-font-weight, 900);
  font-size: var(--nb-font-size-2xl);
  line-height: 1.2;
}

.more-subtitle {
  margin: var(--nb-space-sm) 0 0;
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.more-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--nb-space-lg);
}

.more-card {
  min-width: 0;
}

.more-admin-card {
  grid-column: 1 / -1;
}

.more-search-card {
  grid-column: 1 / -1;
}

.more-tokens-card {
  grid-column: 1 / -1;
}

.more-tokens-description {
  margin: 0 0 var(--nb-space-md);
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.token-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--nb-space-sm);
  margin-bottom: var(--nb-space-md);
}

.token-form > :first-child {
  flex: 2 1 220px;
}

.token-form > :nth-child(2) {
  flex: 1 1 160px;
}

.token-list {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.token-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--nb-space-sm);
  min-width: 0;
}

.token-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.token-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--nb-space-xs, 4px);
  min-width: 0;
}

.token-name {
  font-weight: 700;
  word-break: break-word;
}

.token-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--nb-space-sm);
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.token-created-hint {
  margin: 0 0 var(--nb-space-sm);
  color: var(--nb-ink);
}

.token-plaintext-row {
  display: flex;
  align-items: center;
  gap: var(--nb-space-sm);
}

.token-plaintext {
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 10px;
  border: var(--nb-border);
  border-radius: var(--nb-radius-sm, var(--nb-radius));
  background: var(--nb-secondary);
  font-family: var(--nb-font-mono);
  font-size: 13px;
  word-break: break-all;
}

.more-card-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.more-admin-hint {
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: 12px;
}

.more-admin-description {
  margin: 0 0 var(--nb-space-md);
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.account-summary {
  display: flex;
  align-items: center;
  gap: var(--nb-space-md);
  margin-bottom: var(--nb-space-md);
}

.account-avatar {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  border: var(--nb-border);
  background: var(--nb-primary);
  color: var(--nb-primary-foreground, var(--nb-ink));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--nb-heading-font-family, var(--nb-font-mono));
  font-size: 20px;
  font-weight: var(--nb-heading-font-weight, 900);
}

.account-meta {
  min-width: 0;
}

.account-name {
  font-size: var(--nb-font-size-lg);
  font-weight: var(--nb-font-weight-semibold, 700);
}

.account-role {
  margin-top: 2px;
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.password-divider {
  height: 1px;
  margin: var(--nb-space-md) 0;
  background: var(--nb-border);
}

.password-form {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-sm);
}

.password-form-title {
  margin: 0 0 var(--nb-space-xs, 4px);
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: 12px;
  text-transform: uppercase;
}

.usage-scope {
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: 12px;
}

.usage-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--nb-space-sm);
  margin-bottom: var(--nb-space-md);
}

.usage-label {
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: 12px;
  text-transform: uppercase;
}

.usage-value {
  margin-top: 2px;
  font-size: var(--nb-font-size-lg);
  font-weight: var(--nb-font-weight-semibold, 700);
  word-break: break-word;
}

.usage-retry {
  margin-top: var(--nb-space-sm);
}

.kv-list,
.action-list,
.admin-link-list {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-sm);
}

.session-state {
  display: flex;
  align-items: center;
  gap: var(--nb-space-sm);
  padding-bottom: var(--nb-space-sm);
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.session-list {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-sm);
  margin: 0 0 var(--nb-space-md);
  padding: 0;
  list-style: none;
}

.session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--nb-space-sm);
  min-width: 0;
}

.session-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.session-device {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--nb-space-xs, 4px);
  min-width: 0;
}

.session-device-name {
  font-weight: 700;
}

.session-browser,
.session-meta {
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

.session-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--nb-space-sm);
}

.session-confirm-text {
  margin: 0;
  color: var(--nb-ink);
}

.kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--nb-space-sm);
  min-width: 0;
}

.kv-label {
  flex-shrink: 0;
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: 12px;
  text-transform: uppercase;
}

.kv-value {
  min-width: 0;
  text-align: right;
  word-break: break-word;
}

.admin-link {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--nb-space-sm);
  padding: 12px 14px;
  border: var(--nb-border);
  border-radius: var(--nb-radius);
  background: var(--nb-surface);
  color: inherit;
  text-align: left;
}

.admin-link-main {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.admin-link-icon {
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: var(--nb-border);
  border-radius: var(--nb-radius-sm, var(--nb-radius));
  background: var(--nb-secondary);
  flex-shrink: 0;
}

.admin-link-label {
  min-width: 0;
  word-break: break-word;
}

.admin-link-action,
.admin-empty {
  color: var(--nb-muted-foreground, var(--nb-gray-500));
  font-size: var(--nb-font-size-sm);
}

@media (max-width: 768px) {
  .more-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .usage-metrics {
    grid-template-columns: minmax(0, 1fr);
  }

  .kv-row {
    flex-direction: column;
    align-items: flex-start;
  }

  .kv-value {
    text-align: left;
  }

  .admin-link {
    align-items: flex-start;
    flex-direction: column;
  }

  .admin-link-main {
    width: 100%;
  }

  .admin-link-action {
    padding-left: 44px;
  }
}
</style>
