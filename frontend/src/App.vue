<template>
  <div id="app">
    <router-view v-slot="{ Component, route }">
      <KeepAlive
        :key="`${authStore.user?.id || 'anonymous'}:${authStore.user?.role || 'anonymous'}`"
        :max="10"
      >
        <component v-if="route.meta.keepAlive" :is="Component" :key="route.name || route.path" />
      </KeepAlive>
      <component v-if="!route.meta.keepAlive" :is="Component" />
    </router-view>
  </div>
</template>

<script setup>
import { useAuthStore } from './stores/auth'

const authStore = useAuthStore()
</script>

<style>
#app {
  min-height: 100vh;
}

@media (max-width: 768px) {
  html,
  body,
  #app {
    width: 100%;
    max-width: 100%;
    overflow-x: hidden;
  }
}
</style>
