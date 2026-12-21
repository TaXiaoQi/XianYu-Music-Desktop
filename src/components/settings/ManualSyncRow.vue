<script setup lang="ts">
import type { OverwriteAction } from './accountOverwriteSync';

defineProps<{
  label: string;
  syncing: boolean;
  progress?: string;
  summary: string | null;
  lastSync: string | null;
  errors: string[];
  uploadAction: OverwriteAction;
  downloadAction: OverwriteAction;
}>();

const emit = defineEmits<{
  (e: 'request', action: OverwriteAction): void;
}>();
</script>

<template>
  <div class="flex items-center justify-between gap-4 p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
    <div class="manual-sync-head">
      <div class="upload-copy min-w-0">
        <div class="upload-label text-gray-900 dark:text-white/90">{{ label }}</div>
        <div class="manual-sync-sub text-gray-500 dark:text-white/50 truncate">
          <span v-if="syncing">{{ progress || '正在同步...' }}</span>
          <span v-else-if="summary">上次：{{ summary }}<template v-if="lastSync"> · {{ lastSync }}</template></span>
          <span v-else>未同步</span>
        </div>
        <div v-if="errors.length > 0 && !syncing" class="sync-error-list">
          <div v-for="(err, idx) in errors" :key="idx" class="sync-error-item">
            {{ err }}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="bg-[#EC4141] hover:bg-[#d13b3b] text-white px-3 h-8 rounded-full text-xs font-medium transition active:scale-95 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          :disabled="syncing"
          @click="emit('request', uploadAction)"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          同步至服务器
        </button>
        <button
          type="button"
          class="border border-black/15 dark:border-white/15 hover:border-[#EC4141]/40 text-black/70 dark:text-white/70 hover:text-[#EC4141] px-3 h-8 rounded-full text-xs font-medium transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          :disabled="syncing"
          @click="emit('request', downloadAction)"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          更新至本地
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.manual-sync-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.manual-sync-head > .upload-copy {
  flex: 1 1 0%;
  min-width: 0;
}

.upload-copy {
  min-width: 0;
}

.upload-label {
  font-size: 0.875rem;
  font-weight: 600;
  margin-bottom: 2px;
}

.manual-sync-sub {
  font-size: 0.72rem;
  line-height: 1.4;
  margin-top: 2px;
}

.sync-error-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sync-error-item {
  font-size: 0.68rem;
  color: #dc2626;
  line-height: 1.4;
  word-break: break-all;
}
</style>
