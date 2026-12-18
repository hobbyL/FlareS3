export function findDuplicateToast(toasts, message, type) {
  if (!Array.isArray(toasts)) return null
  return toasts.find((toast) => toast.message === message && toast.type === type) || null
}
