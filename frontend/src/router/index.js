import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { buildLoginRouteLocation, resolvePostLoginNavigation } from '../utils/authRedirect.js'
import {
  beginNavigation,
  clearNavigation,
  createRouteComponentLoader,
} from './navigationFeedback.js'

const routes = [
  {
    path: '/login',
    name: 'Login',
    component: createRouteComponentLoader('Login', () => import('../views/Login.vue')),
  },
  {
    path: '/dashboard',
    name: 'Dashboard',
    component: createRouteComponentLoader('Dashboard', () => import('../views/Dashboard.vue')),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      keepAlive: true,
      navigationSkeleton: 'dashboard',
    },
  },
  {
    path: '/setup',
    name: 'Setup',
    component: createRouteComponentLoader('Setup', () => import('../views/Setup.vue')),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      keepAlive: true,
      navigationSkeleton: 'cards',
    },
  },
  {
    path: '/users',
    name: 'Users',
    component: createRouteComponentLoader('Users', () => import('../views/Users.vue')),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/audit',
    name: 'Audit',
    component: createRouteComponentLoader('Audit', () => import('../views/Audit.vue')),
    meta: { requiresAuth: true, requiresAdmin: true, keepAlive: true },
  },
  {
    path: '/texts',
    alias: '/texts/',
    name: 'Texts',
    component: createRouteComponentLoader('Texts', () => import('../views/Texts.vue')),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/shares',
    name: 'Shares',
    component: createRouteComponentLoader('Shares', () => import('../views/Shares.vue')),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/chat',
    name: 'Chat',
    component: createRouteComponentLoader('Chat', () => import('../views/Chat.vue')),
    meta: { requiresAuth: true, keepAlive: true, navigationSkeleton: 'messages' },
  },
  {
    path: '/more',
    alias: '/more/',
    name: 'More',
    component: createRouteComponentLoader('More', () => import('../views/More.vue')),
    meta: { requiresAuth: true, keepAlive: true, navigationSkeleton: 'cards' },
  },
  {
    path: '/',
    name: 'Files',
    component: createRouteComponentLoader('Files', () => import('../views/Files.vue')),
    meta: { requiresAuth: true, keepAlive: true },
  },
  {
    path: '/mount',
    alias: '/mount/',
    name: 'Mount',
    component: createRouteComponentLoader('Mount', () => import('../views/Mount.vue')),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      keepAlive: true,
      navigationSkeleton: 'cards',
    },
  },
  {
    path: '/files',
    redirect: '/',
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    component: createRouteComponentLoader('NotFound', () => import('../views/NotFound.vue')),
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

  beginNavigation(to)
  next()
})

router.afterEach((to) => {
  clearNavigation(to)
})

router.onError((_error, to) => {
  clearNavigation(to)
})

export default router
