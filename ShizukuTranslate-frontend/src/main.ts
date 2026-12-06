import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { i18n } from './i18n'
import { useAuthStore } from './stores/auth'
import { setSessionExpiredHandler } from './utils/session'
import './style.css'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.use(i18n)

// One place react to an expired / revoked token: drop the credentials and return the user to
// the login page, carrying the current location so login can bring them straight back.
// Without this, a mid-session expiry only showed up as "Forbidden" errors and the stale token
// stayed in storage until the user logged out by hand.
setSessionExpiredHandler(async () => {
  const authStore = useAuthStore()
  authStore.logout()

  // `/auth/me` on first load can answer before the initial navigation resolves, and at that
  // point `currentRoute` is still `/` — which would send the user back to the home page instead
  // of the page the expiry actually interrupted. Wait for the router to settle first.
  await router.isReady()
  const current = router.currentRoute.value
  // Already on the login / registration pages: clearing the credentials is enough.
  // Redirecting here would only bounce the user through their own current page.
  if (current.path === '/login' || current.path === '/register') return

  const redirect = current.fullPath
  router.replace({ path: '/login', query: { redirect, sessionExpired: '1' } })
})

app.mount('#app')
