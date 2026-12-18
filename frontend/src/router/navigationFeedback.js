import { readonly, shallowRef } from 'vue'

const getRouteKey = (route) => {
  if (typeof route?.name === 'string' && route.name) return route.name
  return typeof route?.path === 'string' ? route.path : ''
}

const allowedSkeletonVariants = new Set(['table', 'cards', 'dashboard', 'messages'])

export function createNavigationFeedback() {
  const loadedRoutes = new Set()
  const pendingNavigationState = shallowRef(null)

  const createRouteComponentLoader = (routeName, loadComponent) => {
    const routeKey = String(routeName || '')

    return async () => {
      const component = await loadComponent()
      if (routeKey) loadedRoutes.add(routeKey)
      return component
    }
  }

  const beginNavigation = (route) => {
    if (!route?.meta?.requiresAuth) return false

    const routeKey = getRouteKey(route)
    if (!routeKey) return false

    if (loadedRoutes.has(routeKey)) {
      pendingNavigationState.value = null
      return false
    }

    const skeleton = route.meta.navigationSkeleton
    pendingNavigationState.value = Object.freeze({
      name: routeKey,
      path: route.path,
      variant: allowedSkeletonVariants.has(skeleton) ? skeleton : 'table',
    })
    return true
  }

  const clearNavigation = (route) => {
    const pending = pendingNavigationState.value
    if (!pending || !route || pending.name !== getRouteKey(route)) return false

    pendingNavigationState.value = null
    return true
  }

  return {
    pendingNavigation: readonly(pendingNavigationState),
    createRouteComponentLoader,
    beginNavigation,
    clearNavigation,
    isRouteLoaded: (routeName) => loadedRoutes.has(String(routeName || '')),
  }
}

const navigationFeedback = createNavigationFeedback()

export const pendingNavigation = navigationFeedback.pendingNavigation
export const createRouteComponentLoader = navigationFeedback.createRouteComponentLoader
export const beginNavigation = navigationFeedback.beginNavigation
export const clearNavigation = navigationFeedback.clearNavigation
