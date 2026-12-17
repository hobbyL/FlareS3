import { h } from 'vue'
import {
  Copy,
  Download,
  Eye,
  FolderInput,
  FolderOpen,
  Pencil,
  Share2,
  Trash2,
} from 'lucide-vue-next'
import Tooltip from '../ui/tooltip/Tooltip.vue'
import TableCellText from '../ui/table/TableCellText.vue'
import RowActionsMenu from '../ui/table/RowActionsMenu.vue'
import { getRowActionsColumnWidth } from '../../utils/actionColumnWidths.js'
import {
  formatMountBytes,
  formatMountDateTime,
  isMountedObjectPreviewSupported,
} from '../../utils/mountObjects.js'

export function buildMountTableColumns({
  t,
  locale = 'zh-CN',
  loading = false,
  deleting = false,
  deletingKey = '',
  onOpenFolder = () => {},
  onOpenPreview = () => {},
  onDownloadObject = () => {},
  onDeleteObject = () => {},
  onRenameObject = () => {},
  onMoveObject = () => {},
  onShareFolder = () => {},
  // 跨存储复制：仅多存储配置环境注入（单配置传 undefined 即隐藏入口）
  onCrossCopyObject = undefined,
} = {}) {
  const translate = typeof t === 'function' ? t : (key) => key

  return [
    {
      title: translate('mount.table.name'),
      key: 'name',
      align: 'left',
      ellipsis: true,
      render: (row) => {
        const isFolder = row.kind === 'folder'
        const displayName = isFolder ? `${row.name}/` : row.name

        const onClick = isFolder ? () => onOpenFolder(row.key) : undefined
        return h(Tooltip, { content: row.key }, () =>
          h(
            'span',
            {
              class: ['mount-name', isFolder ? 'is-folder' : ''],
              onClick,
            },
            [
              isFolder
                ? h('span', { class: 'mount-name-icon' }, [h(FolderOpen, { size: 16 })])
                : null,
              h('span', { class: 'mount-name-text' }, displayName),
            ]
          )
        )
      },
    },
    {
      title: translate('mount.table.size'),
      key: 'size',
      width: 120,
      align: 'center',
      ellipsis: true,
      render: (row) =>
        h(TableCellText, { value: row.kind === 'object' ? formatMountBytes(row.size) : '-' }),
    },
    {
      title: translate('mount.table.lastModified'),
      key: 'last_modified',
      width: 190,
      align: 'center',
      ellipsis: true,
      render: (row) =>
        h(TableCellText, {
          value: row.kind === 'object' ? formatMountDateTime(row.last_modified, locale) : '-',
        }),
    },
    {
      title: translate('mount.table.actions'),
      key: 'actions',
      width: getRowActionsColumnWidth(),
      align: 'center',
      ellipsis: false,
      render: (row) => {
        const isFolder = row.kind === 'folder'
        const isDeleting = deleting && deletingKey === row.key

        if (isFolder) {
          return h(RowActionsMenu, {
            groupLabel: translate('mount.table.actions'),
            moreLabel: translate('common.moreActions'),
            disabled: loading || deleting,
            primaryActions: [
              {
                key: 'open-folder',
                label: translate('mount.actions.open'),
                icon: FolderOpen,
                onSelect: () => onOpenFolder(row.key),
              },
            ],
            actions: [
              {
                key: 'share-folder',
                label: translate('mount.shareFolder.actionShare'),
                icon: Share2,
                onSelect: () => onShareFolder(row.key),
              },
              {
                key: 'delete',
                label: translate('mount.actions.delete'),
                icon: Trash2,
                type: 'danger',
                loading: isDeleting,
                onSelect: () => onDeleteObject(row.key),
              },
            ],
          })
        }

        const canPreview = isMountedObjectPreviewSupported(row.key)
        const actions = [
          {
            key: 'download',
            label: translate('mount.actions.download'),
            icon: Download,
            onSelect: () => onDownloadObject(row.key),
          },
          {
            key: 'rename',
            label: translate('mount.move.actionRename'),
            icon: Pencil,
            onSelect: () => onRenameObject(row.key),
          },
          {
            key: 'move',
            label: translate('mount.move.actionMove'),
            icon: FolderInput,
            onSelect: () => onMoveObject(row.key),
          },
        ]

        // 跨存储复制入口：仅多存储配置环境注入（单配置隐藏入口）。
        if (typeof onCrossCopyObject === 'function') {
          actions.push({
            key: 'cross-copy',
            label: translate('mount.crossCopy.action'),
            icon: Copy,
            onSelect: () => onCrossCopyObject(row.key),
          })
        }

        actions.push({
          key: 'delete',
          label: translate('mount.actions.delete'),
          icon: Trash2,
          type: 'danger',
          loading: isDeleting,
          onSelect: () => onDeleteObject(row.key),
        })

        return h(RowActionsMenu, {
          groupLabel: translate('mount.table.actions'),
          moreLabel: translate('common.moreActions'),
          disabled: loading || deleting,
          primaryActions: [
            {
              key: 'preview',
              label: translate('mount.actions.preview'),
              icon: Eye,
              disabled: !canPreview,
              onSelect: () => onOpenPreview(row.key),
            },
          ],
          actions,
        })
      },
    },
  ]
}
