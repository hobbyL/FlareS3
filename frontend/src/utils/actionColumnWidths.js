// The table uses the rendered button content to determine the column width.
// Keeping this as an intrinsic CSS value lets fonts, themes, locales, and
// conditional actions contribute their real width instead of relying on a
// pixel estimate.
const ACTION_COLUMN_WIDTH = 'max-content'

export function getFileActionColumnWidth() {
  return ACTION_COLUMN_WIDTH
}

export function getTextActionColumnWidth() {
  return ACTION_COLUMN_WIDTH
}
