import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '../stores/auth'

const routes: RouteRecordRaw[] = [
  { path: '/login', component: () => import('../views/LoginView.vue') },
  { path: '/register', component: () => import('../views/RegisterView.vue') },
  {
    // 浏览器插件跳转过来的授权确认页。不加 requiresAuth：未登录时由页面自己
    // 带着 redirect 把用户送去登录，登录后跳回本页继续授权。
    path: '/plugin-link',
    component: () => import('../views/PluginLinkView.vue')
  },
  {
    path: '/about',
    component: () => import('../views/AboutView.vue')
  },
  {
    path: '/',
    component: () => import('../views/TranslateView.vue'),
    meta: { requiresAuth: true }
  },
  {
    // Focus mode for super-long translations with coined-term correction on: a bare page
    // that only reports pipeline progress (think → chunk → output → audit) and the output.
    path: '/long-novel',
    component: () => import('../views/LongNovelView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: '/history',
    component: () => import('../views/HistoryView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: '/profile',
    component: () => import('../views/ProfileView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: '/history/:id',
    component: () => import('../views/HistoryDetailView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: '/admin',
    component: () => import('../views/AdminView.vue'),
    meta: { requiresAuth: true, requiresAdmin: true }
  },
  {
    path: '/logs',
    component: () => import('../views/LogView.vue'),
    meta: { requiresAuth: true, requiresAdmin: true }
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

router.beforeEach((to, from, next) => {
  const authStore = useAuthStore()
  if (to.meta.requiresAuth && !authStore.token) {
    // Carry the intended page along so logging in returns the user where they were, instead of
    // dropping them on the home page (the previous behaviour lost their work in progress).
    next(to.path === '/' ? '/login' : { path: '/login', query: { redirect: to.fullPath } })
  } else if (to.meta.requiresAdmin && !authStore.isAdmin) {
    next('/')
  } else {
    next()
  }
})

export default router
