<template>
  <AppLayout>
    <div class="files-page">
      <FilesHeaderToolbar
        :filters="filters"
        :is-mobile="isMobile"
        :is-trash-mode="isTrashMode"
        :is-admin="authStore.isAdmin"
        :loading="filesStore.loading"
        :deleting="deleting"
        :active-action="activeAction"
        :pending-delete-mode="pendingDeleteMode"
        :total="filesStore.total"
        :show-advanced-filters="showAdvancedFilters"
        :has-advanced-filters-active="hasAdvancedFiltersActive"
        :users-loading="usersLoading"
        :owner-options="ownerOptions"
        :status-options="statusOptions"
        :sort-options="sortOptions"
        :view-mode="viewMode"
        @upload="showUploadModal = true"
        @search="handleSearch"
        @refresh="handleRefresh"
        @clear-trash="handleClearTrash"
        @toggle-advanced-filters="toggleAdvancedFilters"
        @set-files-mode="setFilesMode"
        @set-view-mode="setViewMode"
        @update-filter="handleFilterUpdate"
      />

      <section class="files-content">
        <FilesDirBreadcrumb
          v-if="!isTrashMode"
          class="files-dir-breadcrumb"
          :dir="filters.dir"
          :dirs="fileDirs"
          :loading="filesStore.loading || deleting"
          @go-root="goRootDir"
          @go-up="goUpDir"
          @navigate="navigateDir"
        >
          <template #actions>
            <Button
              type="default"
              size="small"
              :disabled="filesStore.loading || deleting || deletingDir"
              @click="openNewFolderModal"
            >
              <FolderPlus :size="16" />
              <span class="files-dir-actions-label">{{ t('files.newFolder') }}</span>
            </Button>
            <Button
              v-if="canDeleteCurrentDir"
              type="default"
              size="small"
              :loading="deletingDir"
              :disabled="filesStore.loading || deleting"
              @click="openDeleteDirModal"
            >
              <Trash2 :size="16" />
              <span class="files-dir-actions-label">{{ t('files.deleteDir') }}</span>
            </Button>
          </template>
        </FilesDirBreadcrumb>

        <Alert
          v-if="fileDirsTruncated"
          type="warning"
          :show-icon="true"
          class="files-dir-truncated-alert"
        >
          {{ t('files.messages.dirsTruncated') }}
        </Alert>

        <FilesBatchActionBar
          :count="selectedFilesCount"
          :is-trash-mode="isTrashMode"
          :submitting="batchSubmitting"
          :pending-action="batchPendingAction"
          @delete="openBatchModal('delete')"
          @restore="handleBatchRestore"
          @permanent-delete="openBatchModal('permanent-delete')"
          @clear="clearSelection"
        />

        <PageSkeleton
          v-if="tableLoading"
          :variant="viewMode === 'table' ? 'table' : 'cards'"
          :columns="columns.length"
          :cards="6"
        />

        <template v-else>
          <FilesTableView
            v-if="viewMode === 'table'"
            :columns="columns"
            :data="filesStore.files"
            :loading="tableLoading"
            :total="filesStore.total"
            :page="pagination.page"
            :page-size="pagination.pageSize"
            :disabled="filesStore.loading || deleting"
            @update:page="changePage"
            @update:page-size="changePageSize"
          />

          <FilesCardView
            v-else
            :files="filesStore.files"
            :loading="filesStore.loading || deleting"
            :initial-loading="tableLoading"
            :has-more="hasMore"
            :active-action="activeAction"
            :is-admin="authStore.isAdmin"
            :current-user-id="authStore.user?.id || ''"
            :is-trash-mode="isTrashMode"
            :selection-enabled="true"
            :selected-id-set="selectedIdSet"
            @show-info="showFileInfo"
            @share="showFileShare"
            @user-share="(row) => showFileShare(row, 'users')"
            @rename="showFileRename"
            @move="showFileMove"
            @delete="handleDelete"
            @restore="handleRestore"
            @delete-permanent="handleDeletePermanent"
            @toggle-selection="toggleRowSelection"
            @load-more="loadMore"
          />
        </template>
      </section>

      <FileInfoModal v-if="showInfoModal" v-model:show="showInfoModal" :file="selectedFile" />

      <FileUploadModal
        v-if="showUploadModal"
        v-model:show="showUploadModal"
        :initial-dir="filters.dir"
        @uploaded="handleUploaded"
      />

      <FileShareModal
        v-if="showShareModal"
        v-model:show="showShareModal"
        :file-id="sharingFileId"
        :filename="sharingFilename"
        :require-login="sharingRequireLogin"
      />

      <UserShareModal
        v-if="showUserShareModal"
        v-model:show="showUserShareModal"
        resource-type="files"
        :resource-id="sharingFileId"
        :resource-name="sharingFilename"
        :require-login="sharingRequireLogin"
        :can-add="sharingCanAdd"
      />

      <FileRenameModal
        v-if="showRenameModal"
        :show="showRenameModal"
        v-model:filename="renamingFilename"
        :loading="renaming"
        @update:show="handleRenameModalUpdate"
        @cancel="closeRenameModal"
        @confirm="handleRenameConfirm"
      />

      <FileMoveModal
        v-if="showMoveModal"
        :show="showMoveModal"
        :source-name="movingFilename"
        :source-dir="movingDir"
        :dirs="fileDirs"
        :loading="moving"
        @update:show="handleMoveModalUpdate"
        @cancel="closeMoveModal"
        @confirm="handleMoveConfirm"
      />

      <Modal
        :show="showNewFolderModal"
        :title="t('files.newFolderTitle')"
        width="420px"
        @update:show="handleNewFolderModalUpdate"
      >
        <div class="files-new-folder-form">
          <label class="files-new-folder-label" for="files-new-folder-name">
            {{ t('files.newFolderLabel') }}
          </label>
          <Input
            id="files-new-folder-name"
            :model-value="newFolderName"
            :placeholder="t('files.newFolderPlaceholder')"
            size="small"
            @update:model-value="newFolderName = String($event || '')"
            @keyup.enter="handleNewFolderConfirm"
          />
          <p class="files-new-folder-hint">{{ newFolderParentText }}</p>
        </div>
        <template #footer>
          <Button type="default" :disabled="creatingFolder" @click="closeNewFolderModal">
            {{ t('common.cancel') }}
          </Button>
          <Button
            type="primary"
            :loading="creatingFolder"
            :disabled="!newFolderName.trim()"
            @click="handleNewFolderConfirm"
          >
            {{ t('files.newFolder') }}
          </Button>
        </template>
      </Modal>

      <Modal
        :show="showDeleteDirModal"
        :title="t('files.deleteDirTitle')"
        width="420px"
        @update:show="handleDeleteDirModalUpdate"
      >
        <p class="files-delete-confirm">
          {{ t('files.deleteDirConfirm', { dir: filters.dir }) }}
        </p>
        <template #footer>
          <Button type="default" :disabled="deletingDir" @click="closeDeleteDirModal">
            {{ t('common.cancel') }}
          </Button>
          <Button type="danger" :loading="deletingDir" @click="handleDeleteDirConfirm">
            {{ t('files.deleteDir') }}
          </Button>
        </template>
      </Modal>

      <Modal
        :show="showDeleteModal"
        :title="deleteModalTitle"
        width="420px"
        @update:show="handleDeleteModalUpdate"
      >
        <p class="files-delete-confirm">
          {{ deleteConfirmText }}
        </p>

        <template #footer>
          <Button type="default" :disabled="deleting" @click="handleDeleteCancel">
            {{ t('common.cancel') }}
          </Button>
          <Button type="danger" :loading="deleting" @click="handleDeleteConfirm">
            {{ deleteActionLabel }}
          </Button>
        </template>
      </Modal>

      <Modal
        :show="showBatchModal"
        :title="batchModalTitle"
        width="420px"
        @update:show="handleBatchModalUpdate"
      >
        <p class="files-delete-confirm">{{ batchConfirmText }}</p>
        <template #footer>
          <Button type="default" :disabled="batchSubmitting" @click="closeBatchModal">
            {{ t('common.cancel') }}
          </Button>
          <Button type="danger" :loading="batchSubmitting" @click="handleBatchConfirm">
            {{ batchActionLabel }}
          </Button>
        </template>
      </Modal>
    </div>
  </AppLayout>
</template>

<script setup>
import { ref, onMounted, onDeactivated, computed, watch, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { FolderPlus, Trash2 } from 'lucide-vue-next'
import { useAuthStore } from '../stores/auth'
import { useFilesStore } from '../stores/files'
import { useThemeStore } from '../stores/theme'
import { useUserOptionsStore } from '../stores/userOptions'
import api from '../services/api'
import AppLayout from '../components/layout/AppLayout.vue'
import FilesBatchActionBar from '../components/files/FilesBatchActionBar.vue'
import FilesHeaderToolbar from '../components/files/FilesHeaderToolbar.vue'
import FilesDirBreadcrumb from '../components/files/FilesDirBreadcrumb.vue'
import { buildFilesTableColumns } from '../components/files/fileTableColumns.js'
import FilesTableView from '../components/files/FilesTableView.vue'
import Button from '../components/ui/button/Button.vue'
import Alert from '../components/ui/alert/Alert.vue'
import Input from '../components/ui/input/Input.vue'
import Modal from '../components/ui/modal/Modal.vue'
import PageSkeleton from '../components/ui/skeleton/PageSkeleton.vue'
import { useMessage } from '../composables/useMessage'
import { useRefreshOnActivated } from '../composables/useRefreshOnActivated'
import { useFileSelection } from '../composables/useFileSelection.js'
import { useResponsiveViewMode } from '../composables/useResponsiveViewMode.js'
import {
  buildFilesQueryParams,
  canManageFileShare,
  isFileDeleted,
  getParentDir,
  extractFileDir,
  collectChildDirs,
} from '../utils/files.js'

const FilesCardView = defineAsyncComponent(() => import('../components/files/FilesCardView.vue'))
const FileInfoModal = defineAsyncComponent(() => import('../components/files/FileInfoModal.vue'))
const FileUploadModal = defineAsyncComponent(
  () => import('../components/files/FileUploadModal.vue')
)
const FileShareModal = defineAsyncComponent(() => import('../components/files/FileShareModal.vue'))
const UserShareModal = defineAsyncComponent(() => import('../components/shares/UserShareModal.vue'))
const FileRenameModal = defineAsyncComponent(
  () => import('../components/files/FileRenameModal.vue')
)
const FileMoveModal = defineAsyncComponent(() => import('../components/files/FileMoveModal.vue'))

const authStore = useAuthStore()
const filesStore = useFilesStore()
const themeStore = useThemeStore()
const userOptionsStore = useUserOptionsStore()
const message = useMessage()
const { t, locale } = useI18n({ useScope: 'global' })
const route = useRoute()

const showInfoModal = ref(false)
const selectedFile = ref(null)
const showUploadModal = ref(false)
const showShareModal = ref(false)
const showUserShareModal = ref(false)
const sharingFileId = ref('')
const sharingFilename = ref('')
const sharingRequireLogin = ref(true)
const sharingCanAdd = ref(true)

const showDeleteModal = ref(false)
const deleting = ref(false)
const pendingDeleteId = ref('')
const pendingDeleteMode = ref('soft')

// ── 重命名 ──

const showRenameModal = ref(false)
const renaming = ref(false)
const renamingFileId = ref('')
const renamingFilename = ref('')

const canRenameFile = (row) =>
  Boolean(row) && row.upload_status === 'completed' && !isFileDeleted(row)

const showFileRename = (row) => {
  if (!canRenameFile(row)) return
  if (deleting.value || renaming.value) return

  renamingFileId.value = String(row.id ?? '')
  renamingFilename.value = String(row.filename ?? '')
  showRenameModal.value = true
}

const closeRenameModal = () => {
  if (renaming.value) return
  showRenameModal.value = false
  renamingFileId.value = ''
  renamingFilename.value = ''
}

const handleRenameModalUpdate = (nextValue) => {
  if (renaming.value) return
  if (!nextValue) {
    closeRenameModal()
    return
  }
  showRenameModal.value = true
}

const handleRenameConfirm = async () => {
  if (renaming.value) return

  const fileId = String(renamingFileId.value || '').trim()
  const newName = String(renamingFilename.value || '').trim()
  if (!fileId || !newName) return

  renaming.value = true
  try {
    await api.renameFile(fileId, { new_name: newName })
    message.success(t('files.messages.renameSuccess'))
    showRenameModal.value = false
    renamingFileId.value = ''
    renamingFilename.value = ''
    await loadFiles()
  } catch (error) {
    message.error(error.response?.data?.error || t('files.messages.renameFailed'))
  } finally {
    renaming.value = false
  }
}

// ── 移动到目录 ──

const showMoveModal = ref(false)
const moving = ref(false)
const movingFileId = ref('')
const movingFilename = ref('')
const movingDir = ref('')

const canMoveFile = (row) =>
  Boolean(row) && row.upload_status === 'completed' && !isFileDeleted(row)

const showFileMove = (row) => {
  if (!canMoveFile(row)) return
  if (deleting.value || moving.value) return

  movingFileId.value = String(row.id ?? '')
  movingFilename.value = String(row.filename ?? '')
  // 文件当前目录来自自身 r2_key（根视图下同列表可含不同目录的文件）
  movingDir.value = extractFileDir(row.r2_key)
  showMoveModal.value = true
}

const closeMoveModal = () => {
  if (moving.value) return
  showMoveModal.value = false
  movingFileId.value = ''
  movingFilename.value = ''
  movingDir.value = ''
}

const handleMoveModalUpdate = (nextValue) => {
  if (moving.value) return
  if (!nextValue) {
    closeMoveModal()
    return
  }
  showMoveModal.value = true
}

const handleMoveConfirm = async ({ toDir } = {}) => {
  if (moving.value) return
  const fileId = String(movingFileId.value || '').trim()
  if (!fileId) return
  const targetDir = String(toDir || '')

  moving.value = true
  try {
    await api.moveFile(fileId, targetDir)
    message.success(
      targetDir
        ? t('files.messages.moveSuccess', { dir: targetDir })
        : t('files.messages.moveSuccessRoot')
    )
    showMoveModal.value = false
    movingFileId.value = ''
    movingFilename.value = ''
    movingDir.value = ''
    await loadFiles()
    // 目录集合可能因此变化（目标目录可能是新目录）
    loadFileDirs()
  } catch (error) {
    message.error(error.response?.data?.error || t('files.messages.moveFailed'))
  } finally {
    moving.value = false
  }
}

// ── 新建 / 删除空目录（库模式） ──

const showNewFolderModal = ref(false)
const creatingFolder = ref(false)
const newFolderName = ref('')
const showDeleteDirModal = ref(false)
const deletingDir = ref(false)

const newFolderParentText = computed(() =>
  filters.value.dir
    ? t('files.newFolderHint', { dir: filters.value.dir })
    : t('files.newFolderHintRoot')
)

// 当前目录「真空」才提供删除：无文件（total=0）且无子目录
const currentChildDirs = computed(() => collectChildDirs(filters.value.dir, fileDirs.value))
const canDeleteCurrentDir = computed(
  () =>
    !isTrashMode.value &&
    Boolean(filters.value.dir) &&
    Number(filesStore.total || 0) === 0 &&
    currentChildDirs.value.length === 0
)

const openNewFolderModal = () => {
  if (filesStore.loading || deleting.value || deletingDir.value) return
  newFolderName.value = ''
  showNewFolderModal.value = true
}

const closeNewFolderModal = () => {
  if (creatingFolder.value) return
  showNewFolderModal.value = false
  newFolderName.value = ''
}

const handleNewFolderModalUpdate = (nextValue) => {
  if (creatingFolder.value) return
  if (!nextValue) {
    closeNewFolderModal()
    return
  }
  showNewFolderModal.value = true
}

const handleNewFolderConfirm = async () => {
  if (creatingFolder.value) return
  const name = String(newFolderName.value || '').trim()
  if (!name) return
  // 在当前目录下创建；完整路径交后端归一化（拒绝穿越/非法字符）
  const fullDir = filters.value.dir ? `${filters.value.dir}/${name}` : name

  creatingFolder.value = true
  try {
    const result = await api.createFileDir(fullDir)
    message.success(t('files.messages.folderCreated'))
    showNewFolderModal.value = false
    newFolderName.value = ''
    // 刷新目录树后进入新目录（展示空目录视图）
    await loadFileDirs()
    navigateDir(String(result?.dir || fullDir))
  } catch (error) {
    message.error(error.response?.data?.error || t('files.messages.folderCreateFailed'))
  } finally {
    creatingFolder.value = false
  }
}

const openDeleteDirModal = () => {
  if (!canDeleteCurrentDir.value) return
  if (filesStore.loading || deleting.value || deletingDir.value) return
  showDeleteDirModal.value = true
}

const closeDeleteDirModal = () => {
  if (deletingDir.value) return
  showDeleteDirModal.value = false
}

const handleDeleteDirModalUpdate = (nextValue) => {
  if (deletingDir.value) return
  if (!nextValue) {
    closeDeleteDirModal()
    return
  }
  showDeleteDirModal.value = true
}

const handleDeleteDirConfirm = async () => {
  if (deletingDir.value) return
  const dir = String(filters.value.dir || '')
  if (!dir) return

  deletingDir.value = true
  try {
    await api.deleteFileDir(dir)
    message.success(t('files.messages.deleteDirSuccess'))
    showDeleteDirModal.value = false
    // 删除后回到上级目录并刷新目录树
    const parent = getParentDir(dir)
    await loadFileDirs()
    navigateDir(parent)
  } catch (error) {
    const status = error.response?.status
    const fallback =
      status === 409 ? t('files.messages.dirNotEmpty') : t('files.messages.deleteDirFailed')
    message.error(error.response?.data?.error || fallback)
  } finally {
    deletingDir.value = false
  }
}

const filters = ref({
  filename: '',
  owner_id: '',
  upload_status: '',
  created_from_date: '',
  created_to_date: '',
  sort_key: 'created_at__desc',
  dir: '',
})

// 当前文件集中出现的全部目录（含祖先），供面包屑子目录导航
const fileDirs = ref([])
// 服务端目录扫描被截断（超出扫描上限）时目录集不完整
const fileDirsTruncated = ref(false)

const isTrashMode = computed(() => filesStore.mode === 'trash')
const showAdvancedFilters = ref(false)
const hasAdvancedFiltersActive = computed(() => {
  const ownerActive = authStore.isAdmin && Boolean(filters.value.owner_id)
  const statusActive = !isTrashMode.value && Boolean(filters.value.upload_status)
  const defaultSortKey = isTrashMode.value ? 'deleted_at__desc' : 'created_at__desc'
  const sortActive = Boolean(filters.value.sort_key && filters.value.sort_key !== defaultSortKey)

  return ownerActive || statusActive || sortActive
})

const toggleAdvancedFilters = () => {
  showAdvancedFilters.value = !showAdvancedFilters.value
}

const handleFilterUpdate = ({ key, value } = {}) => {
  if (!key) return
  filters.value = {
    ...filters.value,
    [key]: value,
  }
}
const deleteModalTitle = computed(() => {
  if (pendingDeleteMode.value === 'clearTrash') return t('files.modals.clearTrashTitle')
  return pendingDeleteMode.value === 'permanent'
    ? t('files.modals.deletePermanentTitle')
    : t('files.modals.deleteTitle')
})
const deleteActionLabel = computed(() => {
  if (pendingDeleteMode.value === 'clearTrash') return t('files.actions.clearTrash')
  return pendingDeleteMode.value === 'permanent'
    ? t('files.actions.deletePermanent')
    : t('files.actions.delete')
})
const deleteConfirmText = computed(() => {
  if (pendingDeleteMode.value === 'clearTrash') return t('files.confirmClearTrash')
  return pendingDeleteMode.value === 'permanent'
    ? t('files.confirmDeletePermanent')
    : t('files.confirmDelete')
})

const { isMobile, viewMode, setViewMode } = useResponsiveViewMode({
  storageKey: 'flares3:files-view-mode',
  desktopDefault: 'table',
  mobileDefault: 'card',
})

const usersLoading = computed(() => userOptionsStore.loading)
const users = computed(() => userOptionsStore.users)
const ownerOptions = computed(() => [
  { label: t('files.filters.allOwners'), value: '' },
  ...users.value.map((u) => ({ label: u.username, value: u.id })),
])

const statusOptions = computed(() => {
  if (isTrashMode.value) {
    return [{ label: t('files.filters.allStatus'), value: 'deleted' }]
  }
  return [
    { label: t('files.filters.allStatus'), value: '' },
    { label: t('files.status.valid'), value: 'completed' },
    { label: t('files.status.invalid'), value: 'deleted' },
  ]
})

const sortOptions = computed(() => {
  const base = [
    { label: t('files.filters.sortCreatedDesc'), value: 'created_at__desc' },
    { label: t('files.filters.sortCreatedAsc'), value: 'created_at__asc' },
    { label: t('files.filters.sortFilenameAsc'), value: 'filename__asc' },
    { label: t('files.filters.sortFilenameDesc'), value: 'filename__desc' },
    { label: t('files.filters.sortSizeDesc'), value: 'size__desc' },
    { label: t('files.filters.sortSizeAsc'), value: 'size__asc' },
  ]
  if (isTrashMode.value) {
    base.unshift(
      { label: t('files.filters.sortDeletedDesc'), value: 'deleted_at__desc' },
      { label: t('files.filters.sortDeletedAsc'), value: 'deleted_at__asc' }
    )
  }
  return base
})

const activeAction = ref('')
const hasLoadedOnce = ref(false)
const tableLoading = computed(() => filesStore.loading && !hasLoadedOnce.value)

const pagination = ref({ page: 1, pageSize: 20 })

const hasMore = computed(() => filesStore.files.length < Number(filesStore.total || 0))

// ── 批量选择 ──
const filesRef = computed(() => filesStore.files)
const {
  pageRowIds,
  selectedIdSet,
  selectedFilesCount,
  allRowsSelected,
  selectAllIndeterminate,
  clearSelection,
  toggleSelectAll,
  toggleRowSelection,
  selectedFiles,
} = useFileSelection(filesRef)

const showBatchModal = ref(false)
const batchSubmitting = ref(false)
const batchPendingAction = ref('') // 'delete' | 'permanent-delete'（restore 无弹窗）

const columns = computed(() =>
  buildFilesTableColumns({
    t,
    locale: locale.value,
    uiTheme: themeStore.uiTheme,
    isTrashMode: isTrashMode.value,
    isAdmin: authStore.isAdmin,
    currentUserId: authStore.user?.id || '',
    loading: filesStore.loading,
    deleting: deleting.value || batchSubmitting.value,
    selectionEnabled: true,
    pageRowIds: pageRowIds.value,
    allRowsSelected: allRowsSelected.value,
    selectAllIndeterminate: selectAllIndeterminate.value,
    selectedIdSet: selectedIdSet.value,
    onToggleSelectAll: toggleSelectAll,
    onToggleRowSelection: toggleRowSelection,
    onShowFileInfo: showFileInfo,
    onShowFileShare: showFileShare,
    onDeleteFile: handleDelete,
    onRestoreFile: handleRestore,
    onDeletePermanent: handleDeletePermanent,
    onRenameFile: showFileRename,
    onMoveFile: showFileMove,
  })
)

const showFileInfo = (row) => {
  if (!row) return
  if (isFileDeleted(row)) return
  selectedFile.value = row
  showInfoModal.value = true
}

const showFileShare = (row, kind = 'link') => {
  if (!row) return
  if (kind === 'users') {
    if (String(row.owner_id || '') !== String(authStore.user?.id || '')) return
  } else if (!canManageFileShare(row)) {
    return
  }
  sharingFileId.value = String(row.id ?? '')
  sharingFilename.value = String(row.filename ?? '')
  sharingRequireLogin.value = Number(row.require_login) !== 0
  sharingCanAdd.value = !isFileDeleted(row) && canManageFileShare(row)
  if (kind === 'users') showUserShareModal.value = true
  else showShareModal.value = true
}

const buildQueryParams = (mode = filesStore.mode) => {
  return buildFilesQueryParams(filters.value, { mode, isAdmin: authStore.isAdmin })
}

const loadUsers = async () => {
  if (!authStore.isAdmin) return
  try {
    await userOptionsStore.fetchActiveUsers()
  } catch (error) {
    message.error(t('files.messages.loadUsersFailed'))
  }
}

let directoryRequestId = 0
let requestedMode = filesStore.mode
const loadFiles = async ({
  page = pagination.value.page,
  append = false,
  mode = requestedMode,
} = {}) => {
  requestedMode = mode
  const result = filesStore.fetchFiles(page, pagination.value.pageSize, buildQueryParams(mode), {
    append,
    mode,
  })
  const requestId = filesStore.requestId
  try {
    if (!(await result) || requestId !== filesStore.requestId) return false
    hasLoadedOnce.value = true
    pagination.value.page = filesStore.page
    return true
  } catch (error) {
    if (requestId !== filesStore.requestId) return false
    requestedMode = filesStore.mode
    message.error(t('files.messages.loadFilesFailed'))
    return false
  } finally {
    if (requestId === filesStore.requestId) activeAction.value = ''
  }
}

// 目录列表仅活动模式有意义（回收站不按目录浏览）
const loadFileDirs = async () => {
  const requestId = ++directoryRequestId
  if (requestedMode === 'trash') {
    fileDirs.value = []
    fileDirsTruncated.value = false
    return
  }
  try {
    const params = {}
    if (authStore.isAdmin && filters.value.owner_id) {
      params.owner_id = filters.value.owner_id
    }
    const data = await api.getFileDirs(params)
    if (requestId !== directoryRequestId) return
    fileDirs.value = Array.isArray(data?.dirs) ? data.dirs : []
    // 服务端扫描超限：目录集不完整，提示而非静默
    fileDirsTruncated.value = data?.truncated === true
  } catch (error) {
    if (requestId !== directoryRequestId) return
    fileDirs.value = []
    fileDirsTruncated.value = false
  }
}

useRefreshOnActivated({
  isLoaded: () => hasLoadedOnce.value,
  isLoading: () => filesStore.loading || userOptionsStore.loading,
  refresh: () => Promise.all([loadFiles({ mode: requestedMode }), loadFileDirs(), loadUsers()]),
})

onDeactivated(() => {
  showInfoModal.value = false
  showShareModal.value = false
  showUserShareModal.value = false
  showRenameModal.value = false
  showMoveModal.value = false
  showNewFolderModal.value = false
  showDeleteDirModal.value = false
  showDeleteModal.value = false
  showBatchModal.value = false
})

// 切换目录：仅改 dir + 重置页码，保持视图模式(table/card)与排序不变
const navigateDir = (prefix) => {
  if (deleting.value) return
  const next = String(prefix || '')
  if (filters.value.dir === next) return
  clearSelection()
  filters.value.dir = next
  pagination.value.page = 1
  loadFiles()
}

const goRootDir = () => navigateDir('')
const goUpDir = () => navigateDir(getParentDir(filters.value.dir))

const handleSearch = () => {
  if (filesStore.loading || deleting.value) return
  clearSelection()
  activeAction.value = 'search'
  pagination.value.page = 1
  loadFiles()
  // owner 维度可能变化 → 刷新目录列表
  loadFileDirs()
}

const handleRefresh = () => {
  if (filesStore.loading || deleting.value) return
  activeAction.value = 'refresh'
  if (viewMode.value === 'card') {
    pagination.value.page = 1
  }
  loadFiles()
  loadFileDirs()
}

const changePage = (page) => {
  if (deleting.value) return
  clearSelection()
  pagination.value.page = page
  loadFiles()
}

const changePageSize = (pageSize) => {
  if (deleting.value) return
  const nextSize = Number(pageSize)
  if (!Number.isFinite(nextSize) || nextSize <= 0) return
  clearSelection()
  pagination.value.pageSize = nextSize
  pagination.value.page = 1
  loadFiles()
}

const loadMore = async () => {
  if (filesStore.loading || deleting.value) return
  if (!hasMore.value) return

  activeAction.value = 'loadMore'
  const nextPage = pagination.value.page + 1
  await loadFiles({ page: nextPage, append: true })
}

const openDeleteModal = (fileId) => {
  const id = String(fileId ?? '').trim()
  if (!id) return
  if (deleting.value) return

  pendingDeleteId.value = id
  showDeleteModal.value = true
}

const closeDeleteModal = () => {
  showDeleteModal.value = false
  pendingDeleteId.value = ''
}

const handleDeleteModalUpdate = (nextValue) => {
  if (deleting.value) return
  if (!nextValue) {
    closeDeleteModal()
    return
  }
  showDeleteModal.value = true
}

const handleDeleteCancel = () => {
  if (deleting.value) return
  closeDeleteModal()
}

const handleDeleteConfirm = async () => {
  if (deleting.value) return

  const fileId = pendingDeleteId.value
  if (!fileId && pendingDeleteMode.value !== 'clearTrash') return

  deleting.value = true

  try {
    if (pendingDeleteMode.value === 'clearTrash') {
      const result = await api.permanentlyDeleteTrashFiles()
      message.success(
        t('files.messages.clearTrashSuccess', {
          deleted: Number(result?.deleted || 0),
          queued: Number(result?.queued || 0),
          total: Number(result?.total || 0),
        })
      )
      closeDeleteModal()
      pagination.value.page = 1
      await loadFiles({ page: 1, mode: 'trash' })
      return
    }

    if (pendingDeleteMode.value === 'permanent') {
      const result = await api.permanentlyDeleteFile(fileId)
      message.success(
        result?.queued
          ? t('files.messages.deletePermanentQueued')
          : t('files.messages.deletePermanentSuccess')
      )
    } else {
      await api.deleteFile(fileId)
      message.success(t('files.messages.deleteSuccess'))
    }

    closeDeleteModal()

    if (viewMode.value === 'card') {
      pagination.value.page = 1
      await loadFiles({ page: 1, mode: filesStore.mode })
    } else {
      if (filesStore.files.length <= 1 && pagination.value.page > 1) {
        pagination.value.page -= 1
      }
      await loadFiles()
    }
  } catch (error) {
    const messageKey =
      pendingDeleteMode.value === 'clearTrash'
        ? 'files.messages.clearTrashFailed'
        : pendingDeleteMode.value === 'permanent'
          ? 'files.messages.deletePermanentFailed'
          : 'files.messages.deleteFailed'
    message.error(t(messageKey))
  } finally {
    deleting.value = false
  }
}

const handleDelete = (fileId) => {
  pendingDeleteMode.value = 'soft'
  openDeleteModal(fileId)
}

const handleDeletePermanent = (fileId) => {
  pendingDeleteMode.value = 'permanent'
  openDeleteModal(fileId)
}

const handleClearTrash = () => {
  if (!isTrashMode.value || deleting.value || filesStore.total <= 0) return
  pendingDeleteMode.value = 'clearTrash'
  openDeleteModal('trash')
}

const handleRestore = async (fileId) => {
  if (deleting.value) return
  const id = String(fileId ?? '').trim()
  if (!id) return

  deleting.value = true
  try {
    await api.restoreFile(id)
    message.success(t('files.messages.restoreSuccess'))

    if (viewMode.value === 'card') {
      pagination.value.page = 1
      await loadFiles({ page: 1, mode: 'trash' })
    } else {
      if (filesStore.files.length <= 1 && pagination.value.page > 1) {
        pagination.value.page -= 1
      }
      await loadFiles({ mode: 'trash' })
    }
  } catch (error) {
    message.error(t('files.messages.restoreFailed'))
  } finally {
    deleting.value = false
  }
}

// ── 批量操作 ──

const batchModalTitle = computed(() =>
  batchPendingAction.value === 'permanent-delete'
    ? t('files.batch.permanentDeleteTitle')
    : t('files.batch.deleteTitle')
)

const batchConfirmText = computed(() =>
  batchPendingAction.value === 'permanent-delete'
    ? t('files.batch.confirmPermanentDelete', { count: selectedFilesCount.value })
    : t('files.batch.confirmDelete', { count: selectedFilesCount.value })
)

const batchActionLabel = computed(() =>
  batchPendingAction.value === 'permanent-delete'
    ? t('files.batch.permanentDelete')
    : t('files.batch.delete')
)

const openBatchModal = (action) => {
  if (batchSubmitting.value || !selectedFilesCount.value) return
  batchPendingAction.value = action
  showBatchModal.value = true
}

const closeBatchModal = () => {
  showBatchModal.value = false
  batchPendingAction.value = ''
}

const handleBatchModalUpdate = (nextValue) => {
  if (batchSubmitting.value) return
  if (!nextValue) closeBatchModal()
}

/** skipped 摘要：全部成功 → success；有跳过 → warning + 首个原因翻译。 */
const reportBatchResult = (done, skipped) => {
  if (!skipped?.length) {
    message.success(t('files.batch.deleteSuccess', { count: done }))
    return
  }
  message.warning(
    t('files.batch.partial', { done, skipped: skipped.length }) +
      `（${skipped
        .slice(0, 3)
        .map((item) => t(`files.batch.reasons.${item.reason}`))
        .join('、')}）`
  )
}

const reloadAfterBatch = async () => {
  clearSelection()
  if (viewMode.value === 'card') {
    pagination.value.page = 1
    await loadFiles({ page: 1, mode: filesStore.mode })
  } else {
    if (filesStore.files.length <= selectedFilesCount.value && pagination.value.page > 1) {
      pagination.value.page -= 1
    }
    await loadFiles()
  }
}

const handleBatchConfirm = async () => {
  if (batchSubmitting.value) return
  const ids = selectedFiles.value.map((item) => String(item.id ?? '')).filter(Boolean)
  if (!ids.length) {
    closeBatchModal()
    return
  }

  batchSubmitting.value = true
  try {
    if (batchPendingAction.value === 'permanent-delete') {
      const result = await api.batchPermanentDeleteFiles(ids)
      const deleted = Number(result?.deleted || 0)
      const queued = Number(result?.queued || 0)
      if (result?.skipped?.length) {
        message.warning(
          t('files.batch.partial', { done: deleted + queued, skipped: result.skipped.length })
        )
      } else {
        message.success(t('files.batch.permanentDeleteSuccess', { count: deleted + queued }))
      }
    } else {
      const result = await api.batchDeleteFiles(ids)
      reportBatchResult(Number(result?.deleted || 0), result?.skipped)
    }
    closeBatchModal()
    await reloadAfterBatch()
  } catch (error) {
    message.error(error.response?.data?.error || t('files.batch.failed'))
  } finally {
    batchSubmitting.value = false
  }
}

const handleBatchRestore = async () => {
  if (batchSubmitting.value || !selectedFilesCount.value) return
  const ids = selectedFiles.value.map((item) => String(item.id ?? '')).filter(Boolean)
  if (!ids.length) return

  batchSubmitting.value = true
  batchPendingAction.value = 'restore'
  try {
    const result = await api.batchRestoreFiles(ids)
    const restored = Number(result?.restored || 0)
    if (result?.skipped?.length) {
      message.warning(
        t('files.batch.partial', { done: restored, skipped: result.skipped.length }) +
          `（${result.skipped
            .slice(0, 3)
            .map((item) => t(`files.batch.reasons.${item.reason}`))
            .join('、')}）`
      )
    } else {
      message.success(t('files.batch.restoreSuccess', { count: restored }))
    }
    await reloadAfterBatch()
  } catch (error) {
    message.error(error.response?.data?.error || t('files.batch.failed'))
  } finally {
    batchSubmitting.value = false
    batchPendingAction.value = ''
  }
}

const setFilesMode = async (mode) => {
  const nextMode = mode === 'trash' ? 'trash' : 'active'
  if (requestedMode === nextMode && pagination.value.page === 1) return

  clearSelection()
  if (nextMode === 'trash') {
    filters.value.upload_status = ''
    filters.value.sort_key = 'deleted_at__desc'
    // 回收站不按目录浏览：清空目录过滤与目录列表
    filters.value.dir = ''
    directoryRequestId++
    fileDirs.value = []
    fileDirsTruncated.value = false
  } else {
    if (filters.value.upload_status === 'deleted') {
      filters.value.upload_status = ''
    }
    // 从回收站切回活动模式时，若排序字段为 deleted_at 则重置
    if (filters.value.sort_key.startsWith('deleted_at')) {
      filters.value.sort_key = 'created_at__desc'
    }
  }

  pagination.value.page = 1
  const applied = await loadFiles({ page: 1, mode: nextMode })
  if (applied && nextMode === 'active') {
    loadFileDirs()
  }
}

const handleUploaded = () => {
  if (requestedMode === 'trash') {
    return
  }
  if (viewMode.value === 'card') {
    pagination.value.page = 1
  }
  loadFiles({ mode: 'active' })
  // 新上传可能引入新目录，刷新目录列表
  loadFileDirs()
}

// 从路由 query 带入搜索词（全局搜索点击跳转时复用文件名筛选）
const applySearchFromRoute = () => {
  const term = String(route.query.q ?? '').trim()
  if (term) {
    filters.value.filename = term
  }
}

onMounted(() => {
  applySearchFromRoute()
  loadFiles({ mode: 'active' })
  loadFileDirs()
  loadUsers()
})

// 已在文件页时再次全局搜索 → query 变化驱动重新加载
watch(
  () => route.query.q,
  (next) => {
    const term = String(next ?? '').trim()
    if (!term || term === filters.value.filename) return
    filters.value.filename = term
    pagination.value.page = 1
    loadFiles({ mode: 'active' })
    loadFileDirs()
  }
)

watch(
  () => filesStore.mode,
  (mode) => {
    if (mode === 'trash') {
      filters.value.upload_status = ''
    }
  },
  { immediate: true }
)

watch(
  [isMobile, viewMode],
  ([mobile, mode]) => {
    if (mobile && mode !== 'card') {
      setViewMode('card')
    }
  },
  { immediate: true }
)
</script>

<style scoped>
.files-page {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-lg);
}

.files-content {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-lg);
}

.files-delete-confirm {
  margin: 0;
  color: var(--nb-muted-foreground, var(--nb-gray-600));
}

.files-dir-truncated-alert {
  margin: 0;
}

.files-dir-actions-label {
  margin-left: 6px;
}

.files-new-folder-form {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-xs);
}

.files-new-folder-label {
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--nb-ink);
}

.files-new-folder-hint {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--nb-muted-foreground, var(--nb-gray-600));
  word-break: break-all;
}

@media (max-width: 768px) {
  .files-page {
    overflow-x: hidden;
    overflow-x: clip;
  }

  .files-content {
    width: 100%;
    min-width: 0;
    max-width: 100%;
  }
}
</style>
