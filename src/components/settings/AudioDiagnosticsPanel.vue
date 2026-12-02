<script setup lang="ts">
// 音频诊断面板：轮询 get_audio_diagnostics 展示独占会话协商结果/环形缓冲水位
// 与 AirPlay 会话统计（重传计数），用于排查输出链路问题。只读、失败静默保留旧值。
import { computed, onMounted, onScopeDispose, ref } from 'vue';
import { playbackApi } from '../../services/tauri/playbackApi';
import type { AudioDiagnosticsPayload } from '../../services/tauri/contracts';

const POLL_INTERVAL_MS = 2000;

const diagnostics = ref<AudioDiagnosticsPayload | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;

async function refresh() {
  try {
    diagnostics.value = await playbackApi.getAudioDiagnostics();
  } catch {
    // 后端不可达时保留上次快照
  }
}

const exclusive = computed(() => diagnostics.value?.exclusive ?? null);
const airplay = computed(() => diagnostics.value?.airplay ?? null);
const ringPercent = computed(() =>
  exclusive.value?.ringPercent == null ? 0 : Math.min(100, Math.max(0, exclusive.value.ringPercent)),
);

const encodingLabels: Record<string, string> = {
  float32: 'Float32',
  int32: 'Int32',
  int32valid24: 'Int32 (有效24bit)',
  int24: 'Int24',
  int16: 'Int16',
};

function formatRate(rate: number): string {
  if (!rate) return '—';
  return `${(rate / 1000).toFixed(rate % 1000 === 0 ? 0 : 1)} kHz`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatSecs(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '—';
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

onMounted(() => {
  void refresh();
  timer = setInterval(() => void refresh(), POLL_INTERVAL_MS);
});

onScopeDispose(() => {
  if (timer !== null) clearInterval(timer);
  timer = null;
});
</script>

<template>
  <section class="space-y-3">
    <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
      <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
      音频诊断
    </h2>
    <div class="flex flex-col overflow-hidden rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
      <div class="desktop-setting-row">
        <div class="min-w-0 flex-1 space-y-1 pr-3">
          <div class="text-sm font-medium text-gray-800 dark:text-gray-200">独占输出会话</div>
          <div v-if="exclusive" class="text-xs text-gray-500 dark:text-gray-400 space-y-0.5">
            <div>
              {{ exclusive.deviceName }} · {{ exclusive.feedKind === 'dop' ? 'DoP 直通' : 'PCM' }} ·
              {{ encodingLabels[exclusive.encoding] ?? exclusive.encoding }} ·
              {{ formatRate(exclusive.sampleRate) }} / {{ exclusive.channels }}ch
              <span v-if="exclusive.nonInterleaved"> · 非交错</span>
            </div>
            <div class="flex items-center gap-2">
              <span>缓冲水位 {{ formatBytes(exclusive.ringStoredBytes) }} / {{ formatBytes(exclusive.ringCapacityBytes) }}</span>
              <div class="h-1.5 w-28 overflow-hidden rounded-full bg-gray-300/50 dark:bg-gray-600/50">
                <div
                  class="h-full rounded-full bg-[#EC4141] transition-all duration-500"
                  :style="{ width: `${ringPercent}%` }"
                ></div>
              </div>
              <span class="tabular-nums">{{ exclusive.ringPercent == null ? '—' : `${ringPercent.toFixed(0)}%` }}</span>
            </div>
          </div>
          <div v-else class="text-xs text-gray-500 dark:text-gray-400">当前无活动独占会话（共享输出模式或未播放）</div>
        </div>
      </div>
      <div class="desktop-setting-row">
        <div class="min-w-0 flex-1 space-y-1 pr-3">
          <div class="text-sm font-medium text-gray-800 dark:text-gray-200">AirPlay 推流会话</div>
          <div v-if="airplay" class="text-xs text-gray-500 dark:text-gray-400 space-y-0.5">
            <div>
              {{ airplay.deviceName ?? '未知设备' }} ·
              <span :class="airplay.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'">
                {{ airplay.reconnecting ? '重连中' : airplay.connected ? '已连接' : '未连接' }}
              </span>
              · {{ formatSecs(airplay.positionSecs) }} / {{ formatSecs(airplay.durationSecs) }}
            </div>
            <div>重传请求 {{ airplay.retransmitRequests }} 次 · 重发包 {{ airplay.retransmitPackets }} 个</div>
          </div>
          <div v-else class="text-xs text-gray-500 dark:text-gray-400">当前无 AirPlay 推流会话</div>
        </div>
      </div>
    </div>
  </section>
</template>
