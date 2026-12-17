const ACTION_COLUMN_WIDTH = 'var(--nb-row-actions-column-width, 110px)'

export function getRowActionsColumnWidth() {
  return ACTION_COLUMN_WIDTH
}

export function getFileActionColumnWidth() {
  return getRowActionsColumnWidth()
}

export function getTextActionColumnWidth() {
  return getRowActionsColumnWidth()
}
