import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { buildLoginRouteLocation, resolvePostLoginNavigation } from '../utils/authRedirect.js'

const routes = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/Login.vue'),
  },
  {
    path: '/dashboard',
    name: 'Dashboard',
    component: () => import('../views/Dashboard.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/setup',
    name: 'Setup',
    component: () => import('../views/Setup.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/users',
    name: 'Users',
    component: () => import('../views/Users.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/audit',
    name: 'Audit',
    component: () => import('../views/Audit.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/texts',
    alias: '/texts/',
    name: 'Texts',
    component: () => import('../views/Texts.vue'),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/shares',
    name: 'Shares',
    component: () => import('../views/Shares.vue'),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/chat',
    name: 'Chat',
    component: () => import('../views/Chat.vue'),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/more',
    alias: '/more/',
    name: 'More',
    component: () => import('../views/More.vue'),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/',
    name: 'Files',
    component: () => import('../views/Files.vue'),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/mount',
    alias: '/mount/',
    name: 'Mount',
    component: () => import('../views/Mount.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/files',
    redirect: '/',
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    component: () => import('../views/NotFound.vue'),
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

router.beforeEach(async (to, _from, next) => {
  const authStore = useAuthStore()

  if (to.path === '/login' && authStore.isAuthenticated) {
    const navigation = resolvePostLoginNavigation(to.query.next)
    if (navigation.type === 'hard') {
      window.location.assign(navigation.target)
      return
    }
    next(navigation.target)
    return
  }

  if (to.meta.requiresAuth) {
    if (!authStore.isAuthenticated) {
      const isValid = await authStore.checkAuth()
      if (!isValid) {
        next(buildLoginRouteLocation(to.fullPath))
        return
      }
    }

    if (to.meta.requiresAdmin && !authStore.isAdmin) {
      next('/')
      return
    }
  }

  next()
})

export default router
