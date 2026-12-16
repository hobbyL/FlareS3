<template>
  <Modal
    :show="show"
    :title="t('userShares.title')"
    width="560px"
    @update:show="emit('update:show', $event)"
  >
    <div class="user-share-modal">
      <p class="resource-name">{{ resourceName }}</p>
      <Alert v-if="resourceType === 'files' && requireLogin === false" type="warning">
        {{ t('userShares.publicLoginWarning') }}
      </Alert>

      <section v-if="canAdd" class="share-section">
        <h3>{{ t('userShares.addTitle') }}</h3>
        <div class="recipient-search">
          <Input
            v-model="query"
            size="small"
            :placeholder="t('userShares.searchPlaceholder')"
            :disabled="saving"
            @keyup.enter="search"
          />
          <Button
            type="default"
            size="small"
            :loading="searching"
            :disabled="saving"
            @click="search"
          >
            {{ t('common.search') }}
          </Button>
        </div>
        <p class="hint">{{ t('userShares.searchHint') }}</p>

        <div v-if="searchResults.length" class="recipient-options">
          <label v-for="recipient in searchResults" :key="recipient.id" class="recipient-option">
            <input
              type="checkbox"
              :checked="selectedIdSet.has(recipient.id)"
              :disabled="saving"
              @change="toggleRecipient(recipient)"
            />
            <span>{{ recipient.username }}</span>
          </label>
        </div>
        <p v-else-if="searched" class="empty-state">{{ t('userShares.noResults') }}</p>

        <div v-if="selectedRecipients.length" class="selected-summary">
          {{ t('userShares.selectedCount', { count: selectedRecipients.length }) }}
          <Button
            type="primary"
            size="small"
            :loading="saving"
            :disabled="saving"
            @click="addSelected"
          >
            {{ t('userShares.addSelected') }}
          </Button>
        </div>
      </section>

      <section class="share-section">
        <h3>{{ t('userShares.recipientsTitle') }}</h3>
        <p v-if="loading" class="empty-state">{{ t('common.loading') }}</p>
        <p v-else-if="!recipients.length" class="empty-state">{{ t('userShares.noRecipients') }}</p>
        <ul v-else class="recipient-list">
          <li v-for="recipient in recipients" :key="recipient.id">
            <span>{{ recipient.username }}</span>
            <Button type="danger" size="small" :disabled="saving" @click="revoke(recipient)">
              {{ t('userShares.revoke') }}
            </Button>
          </li>
        </ul>
      </section>
    </div>

    <template #footer>
      <Button type="default" @click="emit('update:show', false)">{{ t('common.close') }}</Button>
    </template>
  </Modal>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import api from '../../services/api'
import { useMessage } from '../../composables/useMessage'
import Alert from '../ui/alert/Alert.vue'
import Button from '../ui/button/Button.vue'
import Input from '../ui/input/Input.vue'
import Modal from '../ui/modal/Modal.vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  resourceType: { type: String, required: true },
  resourceId: { type: String, required: true },
  resourceName: { type: String, default: '' },
  requireLogin: { type: Boolean, default: true },
  canAdd: { type: Boolean, default: true },
})

const emit = defineEmits(['update:show'])
const { t } = useI18n({ useScope: 'global' })
const message = useMessage()

const loading = ref(false)
const searching = ref(false)
const saving = ref(false)
const recipients = ref([])
const searchResults = ref([])
const selectedRecipients = ref([])
const query = ref('')
const searched = ref(false)
const selectedIdSet = computed(() => new Set(selectedRecipients.value.map((item) => item.id)))
const existingRecipientIdSet = computed(() => new Set(recipients.value.map((item) => item.id)))

const loadRecipients = async () => {
  const resourceId = String(props.resourceId ?? '').trim()
  if (!resourceId) return
  loading.value = true
  try {
    const result = await api.getResourceShares(props.resourceType, resourceId)
    recipients.value = Array.isArray(result?.recipients) ? result.recipients : []
  } catch (error) {
    recipients.value = []
    message.error(error.response?.data?.error || t('userShares.loadFailed'))
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.show, props.resourceType, props.resourceId],
  ([visible]) => {
    if (!visible) return
    query.value = ''
    searchResults.value = []
    selectedRecipients.value = []
    searched.value = false
    loadRecipients()
  },
  { immediate: true }
)

const search = async () => {
  const value = String(query.value ?? '').trim()
  searched.value = true
  if (value.length < 2) {
    searchResults.value = []
    return
  }
  searching.value = true
  try {
    const result = await api.searchShareRecipients(value)
    searchResults.value = Array.isArray(result?.recipients)
      ? result.recipients.filter((recipient) => !existingRecipientIdSet.value.has(recipient.id))
      : []
  } catch (error) {
    searchResults.value = []
    message.error(error.response?.data?.error || t('userShares.searchFailed'))
  } finally {
    searching.value = false
  }
}

const toggleRecipient = (recipient) => {
  const id = String(recipient?.id ?? '').trim()
  if (!id) return
  if (selectedIdSet.value.has(id)) {
    selectedRecipients.value = selectedRecipients.value.filter((item) => item.id !== id)
    return
  }
  selectedRecipients.value = [...selectedRecipients.value, { id, username: recipient.username }]
}

const addSelected = async () => {
  if (saving.value || !selectedRecipients.value.length) return
  saving.value = true
  try {
    const result = await api.addResourceShares(
      props.resourceType,
      props.resourceId,
      selectedRecipients.value.map((item) => item.id)
    )
    recipients.value = Array.isArray(result?.recipients) ? result.recipients : recipients.value
    selectedRecipients.value = []
    searchResults.value = []
    query.value = ''
    searched.value = false
    message.success(t('userShares.addSuccess'))
  } catch (error) {
    message.error(error.response?.data?.error || t('userShares.addFailed'))
  } finally {
    saving.value = false
  }
}

const revoke = async (recipient) => {
  if (saving.value) return
  saving.value = true
  try {
    await api.revokeResourceShare(props.resourceType, props.resourceId, recipient.id)
    recipients.value = recipients.value.filter((item) => item.id !== recipient.id)
    message.success(t('userShares.revokeSuccess'))
  } catch (error) {
    message.error(error.response?.data?.error || t('userShares.revokeFailed'))
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.user-share-modal {
  display: grid;
  gap: 20px;
}

.resource-name {
  margin: 0;
  color: var(--nb-ink);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.share-section {
  display: grid;
  gap: 10px;
}

.share-section h3 {
  margin: 0;
  font-size: 0.95rem;
}

.recipient-search {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}

.hint,
.empty-state {
  margin: 0;
  color: var(--nb-muted);
  font-size: 0.875rem;
}

.recipient-options,
.recipient-list {
  display: grid;
  gap: 6px;
  max-height: 180px;
  overflow: auto;
}

.recipient-option,
.recipient-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--nb-border);
  border-radius: 8px;
}

.recipient-option {
  justify-content: flex-start;
  cursor: pointer;
}

.recipient-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.selected-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
