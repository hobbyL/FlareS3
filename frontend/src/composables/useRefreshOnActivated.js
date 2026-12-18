import { onActivated } from 'vue'

export function createRefreshOnActivatedHandler({ isLoading, refresh }) {
  if (typeof isLoading !== 'function' || typeof refresh !== 'function') {
    throw new TypeError('isLoading and refresh must be functions')
  }

  let hasActivatedOnce = false

  return () => {
    // The initial activation is handled by the page's onMounted loader. Every
    // later activation retries, including when that initial request failed.
    if (!hasActivatedOnce) {
      hasActivatedOnce = true
      return
    }
    if (isLoading()) return

    try {
      const request = refresh()
      if (request && typeof request.catch === 'function') {
        request.catch(() => {})
      }
    } catch {
      // Page loaders own user-facing error handling.
    }
  }
}

export function useRefreshOnActivated(options) {
  onActivated(createRefreshOnActivatedHandler(options))
}
