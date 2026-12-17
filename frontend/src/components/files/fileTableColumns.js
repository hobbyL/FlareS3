import { h } from 'vue'
import { FolderInput, Info, Pencil, RotateCcw, Share2, Trash, Trash2 } from 'lucide-vue-next'
import Tag from '../ui/tag/Tag.vue'
import TableCellText from '../ui/table/TableCellText.vue'
import RowActionsMenu from '../ui/table/RowActionsMenu.vue'
import { getFileActionColumnWidth } from '../../utils/actionColumnWidths.js'
import {
  canManageFileShare,
  formatFileBytes,
  formatFileDateTime,
  getFileDisplayStatus,
  getFileExpiresText,
  getFileRemainingText,
  isFileDeleted,
} from '../../utils/files.js'

export function buildFilesTableColumns({
  t,
  locale = 'zh-CN',
  uiTheme = '',
  isTrashMode = false,
  isAdmin = false,
  currentUserId = '',
  loading = false,
  deleting = false,
  selectionEnabled = false,
  pageRowIds = [],
  allRowsSelected = false,
  selectAllIndeterminate = false,
  selectedIdSet = new Set(),
  onToggleSelectAll = () => {},
  onToggleRowSelection = () => {},
  onShowFileInfo = () => {},
  onShowFileShare = () => {},
  onDeleteFile = () => {},
  onRestoreFile = () => {},
  onDeletePermanent = () => {},
  onRenameFile = () => {},
  onMoveFile = () => {},
} = {}) {
  const translate = typeof t === 'function' ? t : (key) => key
  const selectedKeys = selectedIdSet instanceof Set ? selectedIdSet : new Set()

  const columns = [
    {
      title: translate('files.columns.filename'),
      key: 'filename',
      align: 'left',
      ellipsis: true,
      render: (row) =>
        h('div', { class: 'file-name-cell' }, [
          h(TableCellText, { value: row.filename }),
          row.shared_by
            ? h(Tag, { type: 'info', size: 'small' }, () =>
                translate('userShares.sharedBy', { name: row.shared_by })
              )
            : null,
        ]),
    },
    {
      title: translate('files.columns.size'),
      key: 'size',
      width: 100,
      align: 'center',
      ellipsis: true,
      render: (row) => h(TableCellText, { value: formatFileBytes(row.size) }),
    },
    {
      title: translate('files.columns.expires'),
      key: 'expires_in',
      width: 100,
      align: 'center',
      ellipsis: true,
      render: (row) => h(TableCellText, { value: getFileExpiresText(row, translate) }),
    },
    {
      title: translate('files.columns.status'),
      key: 'status',
      width: 80,
      align: 'center',
      ellipsis: false,
      render: (row) => {
        const { text, tagType } = getFileDisplayStatus(row, translate)
        return h(
          Tag,
          {
            type: tagType,
            size: 'small',
          },
          () => text
        )
      },
    },
    {
      title: translate('files.columns.remaining'),
      key: 'remaining_time',
      width: 160,
      align: 'center',
      ellipsis: true,
      render: (row) =>
        h(TableCellText, {
          value: getFileRemainingText(row, { isTrashMode }),
        }),
    },
    {
      title: isTrashMode
        ? translate('files.columns.deletedAt')
        : translate('files.columns.uploadedAt'),
      key: isTrashMode ? 'deleted_at' : 'created_at',
      width: 160,
      align: 'center',
      ellipsis: true,
      render: (row) =>
        h(TableCellText, {
          value: formatFileDateTime(isTrashMode ? row.deleted_at : row.created_at, locale),
        }),
    },
    ...(isAdmin
      ? [
          {
            title: translate('files.columns.owner'),
            key: 'owner',
            width: 120,
            align: 'center',
            ellipsis: true,
            render: (row) => h(TableCellText, { value: row.owner_username || row.owner_id }),
          },
        ]
      : []),
    {
      title: translate('files.columns.actions'),
      key: 'actions',
      width: getFileActionColumnWidth(),
      align: 'center',
      ellipsis: false,
      fixed: 'right',
      render: (row) => {
        const disabled = loading || deleting
        if (isTrashMode) {
          return h(RowActionsMenu, {
            groupLabel: translate('files.columns.actions'),
            moreLabel: translate('common.moreActions'),
            disabled,
            primaryActions: [
              {
                key: 'restore',
                label: translate('files.actions.restore'),
                icon: RotateCcw,
                onSelect: () => onRestoreFile(row.id),
              },
            ],
            actions: [
              ...(String(row.owner_id || '') === String(currentUserId || '')
                ? [
                    {
                      key: 'manage-user-shares',
                      label: translate('userShares.title'),
                      icon: Share2,
                      onSelect: () => onShowFileShare(row, 'users'),
                    },
                  ]
                : []),
              {
                key: 'delete-permanent',
                label: translate('files.actions.deletePermanent'),
                icon: Trash,
                type: 'danger',
                onSelect: () => onDeletePermanent(row.id),
              },
            ],
          })
        }

        const rowDisabled = disabled || isFileDeleted(row)
        const isShared = Boolean(row.shared_by)
        const canManage = String(row.owner_id || '') === String(currentUserId || '')
        const shareDisabled = disabled || isShared || !canManage || !canManageFileShare(row)
        // 仅完成上传的文件可重命名（pending/uploading 等未落远端，改名无对象可 move）
        const renameDisabled = rowDisabled || row.upload_status !== 'completed'
        return h(RowActionsMenu, {
          groupLabel: translate('files.columns.actions'),
          moreLabel: translate('common.moreActions'),
          disabled,
          primaryActions: [
            {
              key: 'details',
              label: translate('common.details'),
              icon: Info,
              disabled: rowDisabled,
              onSelect: () => onShowFileInfo(row),
            },
          ],
          actions: !isShared
            ? [
                {
                  key: 'rename',
                  label: translate('files.rename.action'),
                  icon: Pencil,
                  disabled: renameDisabled,
                  onSelect: () => onRenameFile(row),
                },
                {
                  key: 'move',
                  label: translate('files.move.action'),
                  icon: FolderInput,
                  disabled: renameDisabled,
                  onSelect: () => onMoveFile(row),
                },
                {
                  key: 'share',
                  label: translate('files.actions.share'),
                  icon: Share2,
                  disabled: shareDisabled,
                  onSelect: () => onShowFileShare(row),
                },
                ...(canManage
                  ? [
                      {
                        key: 'manage-user-shares',
                        label: translate('userShares.title'),
                        icon: Share2,
                        disabled: disabled || isFileDeleted(row),
                        onSelect: () => onShowFileShare(row, 'users'),
                      },
                    ]
                  : []),
                {
                  key: 'delete',
                  label: translate('files.actions.delete'),
                  icon: Trash2,
                  type: 'danger',
                  disabled: rowDisabled,
                  onSelect: () => onDeleteFile(row.id),
                },
              ]
            : [],
        })
      },
    },
  ]

  if (selectionEnabled) {
    columns.unshift({
      title: '',
      key: 'select',
      width: 48,
      align: 'center',
      ellipsis: false,
      titleRender: () =>
        h('input', {
          class: 'files-checkbox',
          type: 'checkbox',
          disabled: loading || deleting || pageRowIds.length === 0,
          checked: allRowsSelected,
          indeterminate: selectAllIndeterminate,
          onChange: (event) => onToggleSelectAll(Boolean(event?.target?.checked)),
        }),
      render: (row) => {
        const id = String(row?.id ?? '').trim()
        return h('input', {
          class: 'files-checkbox',
          type: 'checkbox',
          disabled: loading || deleting || !id || Boolean(row?.shared_by),
          checked: selectedKeys.has(id),
          onChange: (event) => onToggleRowSelection(id, Boolean(event?.target?.checked)),
        })
      },
    })
  }

  return columns
}
