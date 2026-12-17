<script setup>
import { computed } from 'vue'
import { LoaderCircle, MoreHorizontal } from 'lucide-vue-next'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'radix-vue'
import Button from '../button/Button.vue'
import Tooltip from '../tooltip/Tooltip.vue'

const props = defineProps({
  groupLabel: {
    type: String,
    required: true,
  },
  moreLabel: {
    type: String,
    required: true,
  },
  primaryActions: {
    type: Array,
    default: () => [],
  },
  actions: {
    type: Array,
    default: () => [],
  },
  disabled: {
    type: Boolean,
    default: false,
  },
})

const busy = computed(
  () =>
    props.primaryActions.some((action) => action.loading) ||
    props.actions.some((action) => action.loading)
)

const isActionDisabled = (action) => props.disabled || action.disabled || action.loading
const selectAction = (action) => action.onSelect?.()
</script>

<template>
  <div class="row-actions" role="group" :aria-label="groupLabel">
    <Tooltip
      v-for="action in primaryActions"
      :key="action.key || action.label"
      :content="action.label"
    >
      <Button
        class="row-action-icon-button"
        :type="action.type || 'default'"
        size="small"
        :disabled="isActionDisabled(action)"
        :aria-label="action.label"
        @click.stop="selectAction(action)"
      >
        <LoaderCircle v-if="action.loading" :size="16" class="row-action-spinner" />
        <component :is="action.icon" v-else-if="action.icon" :size="16" />
      </Button>
    </Tooltip>

    <DropdownMenuRoot v-if="actions.length" :modal="false">
      <DropdownMenuTrigger as-child>
        <Button
          class="row-action-icon-button row-action-menu-trigger"
          type="default"
          size="small"
          :disabled="disabled || busy"
          :aria-label="moreLabel"
          :title="moreLabel"
        >
          <LoaderCircle v-if="busy" :size="16" class="row-action-spinner" />
          <MoreHorizontal v-else :size="18" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuPortal>
        <DropdownMenuContent class="row-action-menu-content" align="end" :side-offset="4">
          <DropdownMenuItem
            v-for="action in actions"
            :key="action.key || action.label"
            class="row-action-menu-item"
            :class="{ 'is-danger': action.type === 'danger' }"
            :disabled="isActionDisabled(action)"
            @select="selectAction(action)"
          >
            <LoaderCircle
              v-if="action.loading"
              :size="16"
              class="row-action-menu-icon row-action-spinner"
            />
            <component
              :is="action.icon"
              v-else-if="action.icon"
              :size="16"
              class="row-action-menu-icon"
            />
            <span>{{ action.label }}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenuRoot>
  </div>
</template>

<style scoped>
:global(:root) {
  --nb-row-actions-column-width: 110px;
}

.row-actions {
  display: flex;
  width: max-content;
  min-width: max-content;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
}

:deep(.row-action-icon-button) {
  box-sizing: border-box;
  width: 36px;
  min-width: 36px;
  height: 36px;
  padding: 0;
}

.row-action-spinner {
  animation: row-action-spin 0.8s linear infinite;
}

:global(.row-action-menu-content) {
  z-index: 1200;
  min-width: max-content;
  max-width: min(280px, calc(100vw - 24px));
  padding: 4px;
  border: var(--nb-border, 1px solid var(--border));
  border-radius: var(--nb-radius-md, var(--nb-radius));
  background: var(--popover, var(--nb-surface));
  color: var(--popover-foreground, var(--nb-black));
  box-shadow: var(--nb-shadow-lg, var(--nb-shadow));
  outline: none;
}

:global(.row-action-menu-item) {
  display: flex;
  min-height: 36px;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: var(--nb-radius-sm, 4px);
  color: inherit;
  cursor: default;
  font-family: var(--nb-font-ui, inherit);
  font-size: 14px;
  line-height: 1.25;
  outline: none;
  user-select: none;
  white-space: nowrap;
}

:global(.row-action-menu-item[data-highlighted]) {
  background: var(--accent, var(--nb-gray-100));
  color: var(--accent-foreground, var(--nb-black));
}

:global(.row-action-menu-item[data-disabled]) {
  cursor: not-allowed;
  opacity: 0.5;
}

:global(.row-action-menu-item.is-danger) {
  color: var(--destructive, var(--nb-danger));
}

:global(.row-action-menu-item.is-danger[data-highlighted]) {
  background: color-mix(in oklab, var(--destructive, var(--nb-danger)) 12%, transparent);
  color: var(--destructive, var(--nb-danger));
}

:global(.row-action-menu-icon) {
  flex: 0 0 auto;
}

@keyframes row-action-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
