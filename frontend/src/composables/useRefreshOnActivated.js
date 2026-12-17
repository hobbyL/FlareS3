import { onActivated } from 'vue'

export function createRefreshOnActivatedHandler({ isLoaded, isLoading, refresh }) {
  if (
    typeof isLoaded !== 'function' ||
    typeof isLoading !== 'function' ||
    typeof refresh !== 'function'
  ) {
    throw new TypeError('isLoaded, isLoading, and refresh must be functions')
  }

  return () => {
    if (!isLoaded() || isLoading()) return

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
