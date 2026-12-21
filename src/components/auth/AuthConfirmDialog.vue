<script setup lang="ts">
withDefaults(defineProps<{
  open: boolean;
  title: string;
  description?: string;
  zClass?: string;
  confirmText: string;
  busy?: boolean;
  busyText?: string;
}>(), {
  description: '',
  zClass: 'z-[200]',
  busy: false,
  busyText: '提交中…',
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'confirm'): void;
}>();
</script>

<template>
  <Teleport to="body">
    <Transition name="avatar-modal">
      <div
        v-if="open"
        class="fixed inset-0 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
        :class="zClass"
        @click.self="emit('close')"
      >
        <div class="logout-confirm-card">
          <slot name="icon" />
          <h3 class="logout-confirm-title">{{ title }}</h3>
          <p v-if="description" class="logout-confirm-desc">{{ description }}</p>
          <slot />
          <div class="logout-confirm-actions" :class="{ 'mt-5': !!$slots.default }">
            <button
              type="button"
              class="logout-btn logout-btn--ghost"
              :disabled="busy"
              @click="emit('close')"
            >
              取消
            </button>
            <button
              type="button"
              class="logout-btn logout-btn--danger"
              :disabled="busy"
              @click="emit('confirm')"
            >
              {{ busy ? busyText : confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.logout-confirm-card {
  width: min(86vw, 360px);
  background: #ffffff;
  color: #1f2937;
  border-radius: 16px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.18), 0 4px 16px rgba(0, 0, 0, 0.08);
  padding: 24px 22px 20px;
  text-align: center;
  border: 1px solid rgba(0, 0, 0, 0.06);
}

.logout-confirm-title {
  font-size: 1.05rem;
  font-weight: 700;
  color: #1f2937;
  margin: 0 0 8px;
}

.logout-confirm-desc {
  font-size: 0.85rem;
  line-height: 1.55;
  color: rgba(75, 85, 99, 0.9);
  margin: 0 0 20px;
}

.logout-confirm-actions {
  display: flex;
  gap: 10px;
  justify-content: center;
}

.logout-btn {
  flex: 1;
  height: 38px;
  border-radius: 999px;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease, border-color 160ms ease;
  border: 1px solid transparent;
}

.logout-btn--ghost {
  border-color: rgba(148, 163, 184, 0.24);
  background: transparent;
  color: rgba(100, 116, 139, 0.9);
}

.logout-btn--ghost:hover {
  background: rgba(15, 23, 42, 0.04);
  color: rgb(31 41 55);
}

.logout-btn--danger {
  background: #EC4141;
  color: #ffffff;
}

.logout-btn--danger:hover {
  background: #d13b3b;
}

.logout-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.logout-btn--danger:disabled,
.logout-btn--danger:disabled:hover {
  background: rgba(236, 65, 65, 0.45);
}

.avatar-modal-enter-active,
.avatar-modal-leave-active {
  transition: opacity 0.22s ease;
}

.avatar-modal-enter-from,
.avatar-modal-leave-to {
  opacity: 0;
}

.avatar-modal-enter-active .logout-confirm-card,
.avatar-modal-leave-active .logout-confirm-card {
  transition: opacity 0.22s cubic-bezier(0.34, 1.56, 0.64, 1), transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.avatar-modal-enter-from .logout-confirm-card,
.avatar-modal-leave-to .logout-confirm-card {
  opacity: 0;
  transform: scale(0.92) translateY(8px);
}

html.dark .logout-confirm-card {
  background: #262626;
  color: rgba(255, 255, 255, 0.92);
  border-color: rgba(255, 255, 255, 0.08);
}

html.dark .logout-confirm-title {
  color: rgba(255, 255, 255, 0.96);
}

html.dark .logout-confirm-desc {
  color: rgba(255, 255, 255, 0.6);
}

html.dark .logout-btn--ghost {
  border-color: rgba(255, 255, 255, 0.12);
  color: rgba(255, 255, 255, 0.7);
}

html.dark .logout-btn--ghost:hover {
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.96);
}
</style>
