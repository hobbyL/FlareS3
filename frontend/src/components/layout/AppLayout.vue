<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import BrutalSidebar from './BrutalSidebar.vue'
import MobileTabbar from './MobileTabbar.vue'
import PageSkeleton from '../ui/skeleton/PageSkeleton.vue'
import SkeletonBlock from '../ui/skeleton/SkeletonBlock.vue'
import { pendingNavigation } from '../../router/navigationFeedback.js'

defineProps({
  maxWidth: { type: String, default: '100%' },
})

const sidebarCollapsed = ref(false)
const sidebarCollapsedKey = 'flares3:sidebar-collapsed'
const isNavigationPending = computed(() => Boolean(pendingNavigation.value))

onMounted(() => {
  if (typeof window === 'undefined') {
    return
  }

  const stored = window.localStorage.getItem(sidebarCollapsedKey)
  if (stored === null) {
    return
  }

  sidebarCollapsed.value = stored === 'true'
})

watch(sidebarCollapsed, (value) => {
  if (typeof window === 'undefined') {
    return
  }

  window.localStorage.setItem(sidebarCollapsedKey, String(value))
})
</script>

<template>
  <div class="app-layout" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <BrutalSidebar v-model:collapsed="sidebarCollapsed" class="layout-sidebar" />

    <main class="main-content">
      <div class="content-container" :style="{ maxWidth }">
        <div class="route-content" :aria-busy="isNavigationPending">
          <div v-show="!isNavigationPending" class="route-content-slot">
            <slot></slot>
          </div>
          <div v-if="pendingNavigation" class="route-loading-state">
            <div class="route-loading-header" aria-hidden="true">
              <SkeletonBlock width="min(280px, 54%)" height="28px" radius="6px" />
              <SkeletonBlock width="min(420px, 76%)" height="14px" radius="6px" />
            </div>
            <PageSkeleton :variant="pendingNavigation.variant" />
          </div>
        </div>
      </div>
    </main>

    <MobileTabbar />
  </div>
</template>

<style scoped>
.app-layout {
  min-height: 100vh;
  background: var(--nb-bg);
  --app-mobile-tabbar-height: 72px;
  --app-mobile-tabbar-offset: calc(
    var(--app-mobile-tabbar-height) + env(safe-area-inset-bottom, 0px)
  );
}

.main-content {
  margin-left: 240px;
  min-height: 100vh;
  padding: var(--nb-space-lg);
  transition: margin-left 0.2s ease;
}

/* shadcn/ui theme: Compact spacing */
:root[data-ui-theme='shadcn'] .main-content {
  padding: var(--nb-space-lg);
}

.sidebar-collapsed .main-content {
  margin-left: 72px;
}

.content-container {
  margin: 0 auto;
}

.route-content,
.route-content-slot,
.route-loading-state {
  width: 100%;
  min-width: 0;
}

.route-loading-header {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-sm);
  margin-bottom: var(--nb-space-lg);
}

/* shadcn/ui theme: Compact gap between cards */
:root[data-ui-theme='shadcn'] .content-container {
  display: flex;
  flex-direction: column;
  gap: var(--nb-space-md);
}

@media (max-width: 768px) {
  .app-layout,
  .content-container {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    overflow-x: hidden;
    overflow-x: clip;
  }

  .layout-sidebar {
    display: none;
  }

  .main-content,
  .sidebar-collapsed .main-content {
    margin-left: 0;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: var(--nb-space-md);
    padding-bottom: calc(var(--nb-space-xl) + var(--app-mobile-tabbar-offset));
    overflow-x: hidden;
    overflow-x: clip;
  }

  /* shadcn/ui theme: Reduce padding on mobile */
  :root[data-ui-theme='shadcn'] .main-content {
    padding: var(--nb-space-md);
    padding-bottom: calc(var(--nb-space-xl) + var(--app-mobile-tabbar-offset));
  }
}
</style>
