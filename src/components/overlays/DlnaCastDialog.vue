<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Cast, Loader2, MonitorPlay, RefreshCw, Speaker, Tv, X } from 'lucide-vue-next';

import { useDlnaCastStore, type CastListItem } from '../../features/playback/castStore';
import { useToast } from '../../composables/toast';

const props = defineProps<{
  visible: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
}>();

const castStore = useDlnaCastStore();
const { showToast } = useToast();

const isScanning = ref(false);
const connectingKey = ref('');

const connected = computed(() => castStore.isCasting);

const dlnaTargets = computed(() => castStore.castTargets.filter(t => t.kind === 'dlna'));
const airplayTargets = computed(() => castStore.castTargets.filter(t => t.kind === 'airplay'));

const deviceIcon = (modelName: string) => {
  const name = modelName.toLowerCase();
  if (/tv|television|tvbox|projector|投/.test(name)) return Tv;
  if (/speaker|audio|sound|音箱|音响/.test(name)) return Speaker;
  return MonitorPlay;
};

const scan = async (timeoutMs = 2500) => {
  if (isScanning.value) return;
  isScanning.value = true;
  try {
    const count = await castStore.scanDevices(timeoutMs);
    if (count === 0) {
      const retry = await castStore.scanDevices(3000).catch(() => 0);
      if (retry === 0) {
        showToast('未发现设备，请确认 DLNA 设备与 AirPlay 音箱在本机同一局域网', 'info');
      }
    }
  } catch (e) {
    console.warn('[cast] 设备扫描失败:', e);
    showToast('设备扫描失败，请检查防火墙设置', 'error');
  } finally {
    isScanning.value = false;
  }
};

const connect = async (item: CastListItem) => {
  if (connectingKey.value) return;
  connectingKey.value = item.key;
  const togglingOff = item.kind === 'airplay'
    && !!item.airplay
    && castStore.airplaySelectedIds.includes(item.airplay.id);
  try {
    await castStore.connect(item);
    showToast(
      togglingOff ? `已断开「${item.name}」` : `已连接「${item.name}」，播放歌曲即可投屏`,
      'success',
    );
  } catch (e) {
    console.warn('[cast] 连接失败:', e);
    showToast(togglingOff ? `断开「${item.name}」失败` : `连接「${item.name}」失败`, 'error');
  } finally {
    connectingKey.value = '';
  }
};

const isAirplaySelected = (item: CastListItem): boolean =>
  item.kind === 'airplay' && !!item.airplay
  && castStore.airplaySelectedIds.includes(item.airplay.id);

const disconnect = async () => {
  try {
    await castStore.disconnect(true);
    showToast('已断开投屏', 'info');
  } catch {
    showToast('断开投屏失败', 'error');
  }
};

const close = () => emit('update:visible', false);

watch(
  () => props.visible,
  (visible) => {
    if (visible && !connected.value && castStore.castTargets.length === 0) {
      void scan();
    }
  },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="fixed inset-0 z-[10000] flex items-center justify-center p-4"
    >
      <div
        class="absolute inset-0 bg-black/40 backdrop-blur-sm transition-opacity duration-300 ease-out"
        @click="close"
      ></div>

      <div
        class="relative bg-white/85 dark:bg-zinc-900/90 backdrop-blur-md rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden transform transition-all duration-300 border border-white/20 ring-1 ring-black/5 dark:border-white/10"
      >
        <div class="flex items-center justify-between px-5 pt-4 pb-2">
          <div class="flex items-center gap-2">
            <Cast class="h-4 w-4 text-[#EC4141]" />
            <h3 class="text-[15px] font-bold text-gray-900 dark:text-white leading-6">投屏</h3>
          </div>
          <button
            class="flex items-center justify-center w-7 h-7 rounded-full text-gray-400 hover:text-gray-700 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            @click="close"
          >
            <X class="h-4 w-4" />
          </button>
        </div>

        <div v-if="connected" class="px-5 pb-2">
          <div class="rounded-xl border border-[#EC4141]/20 bg-[#EC4141]/5 p-4">
            <div class="flex items-center gap-3">
              <div class="flex items-center justify-center w-10 h-10 rounded-full bg-[#EC4141]/10 shrink-0">
                <component
                  :is="castStore.targetType === 'airplay' ? Speaker : MonitorPlay"
                  class="h-5 w-5 text-[#EC4141]"
                />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-sm font-semibold text-gray-900 dark:text-white truncate">
                  {{ castStore.castTargetName }}
                </div>
                <div class="text-[11px] text-gray-500 dark:text-white/45 truncate">
                  {{ castStore.targetType === 'airplay'
                    ? `AirPlay · ${castStore.airplaySelectedIds.length} 台设备`
                    : castStore.device?.model_name || 'DLNA 设备' }}
                  <span v-if="castStore.tvState === 'PLAYING'" class="text-[#EC4141]"> · 播放中</span>
                  <span v-else-if="castStore.tvState === 'PAUSED_PLAYBACK'" class="text-amber-500"> · 已暂停</span>
                </div>
              </div>
            </div>
            <button
              class="mt-3 w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-200/60 bg-white/60 px-3 py-2 text-xs font-medium text-gray-700 transition hover:border-[#EC4141]/40 hover:text-[#EC4141] dark:border-white/10 dark:bg-white/5 dark:text-white/70 dark:hover:text-[#EC4141]"
              @click="disconnect"
            >
              断开投屏
            </button>
          </div>
          <p class="mt-2 px-1 text-[11px] leading-4 text-gray-400 dark:text-white/35">
            连接后本端播放将自动投到设备；AirPlay 音箱可多选组网同播，再次点按已连接音箱即断开。
          </p>
        </div>

        <div class="px-5" :class="connected ? 'pb-4' : 'pb-4'">
          <div class="flex items-center justify-between py-2">
            <span class="text-xs text-gray-500 dark:text-white/45">局域网设备</span>
            <button
              class="flex items-center gap-1 text-xs text-gray-500 hover:text-[#EC4141] dark:text-white/50 dark:hover:text-[#EC4141] transition-colors disabled:opacity-50"
              :disabled="isScanning"
              @click="scan()"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="isScanning ? 'animate-spin' : ''" />
              重新扫描
            </button>
          </div>

          <div class="max-h-64 overflow-y-auto custom-scrollbar space-y-1.5">
            <div
              v-if="isScanning && castStore.castTargets.length === 0"
              class="flex flex-col items-center justify-center py-8 text-gray-400 dark:text-white/35"
            >
              <Loader2 class="h-6 w-6 animate-spin mb-2" />
              <span class="text-xs">正在扫描局域网设备…</span>
            </div>
            <div
              v-else-if="castStore.castTargets.length === 0"
              class="flex flex-col items-center justify-center py-8 text-gray-400 dark:text-white/35"
            >
              <Cast class="h-6 w-6 mb-2" />
              <span class="text-xs text-center leading-5">未发现设备<br/>请确认电视/音箱已开启 DLNA 或 AirPlay 且与本机同一网络</span>
            </div>
            <template v-else>
              <div
                v-if="dlnaTargets.length > 0"
                class="flex items-center gap-1.5 px-1 pt-1 text-[10px] text-gray-400 dark:text-white/35"
              >
                <MonitorPlay class="h-3 w-3" />
                电视 / 盒子 · DLNA
              </div>
              <button
                v-for="item in dlnaTargets"
                :key="item.key"
                class="w-full flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors"
                :class="connectingKey === item.key
                  ? 'border-[#EC4141]/30 bg-[#EC4141]/5'
                  : 'border-gray-200/50 bg-white/40 hover:border-[#EC4141]/30 hover:bg-white/70 dark:border-white/8 dark:bg-white/5 dark:hover:bg-white/10'"
                :disabled="!!connectingKey"
                @click="connect(item)"
              >
                <div class="flex items-center justify-center w-9 h-9 rounded-full bg-gray-100 dark:bg-white/8 shrink-0">
                  <component
                    :is="deviceIcon(item.sub)"
                    class="h-4.5 w-4.5 text-gray-500 dark:text-white/50"
                  />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium text-gray-800 dark:text-white/85 truncate">
                    {{ item.name }}
                  </div>
                  <div class="text-[10px] text-gray-400 dark:text-white/35 truncate">
                    {{ item.sub }}
                  </div>
                </div>
                <Loader2 v-if="connectingKey === item.key" class="h-4 w-4 animate-spin text-[#EC4141]" />
              </button>

              <div
                v-if="airplayTargets.length > 0"
                class="flex items-center gap-1.5 px-1 pt-2 text-[10px] text-gray-400 dark:text-white/35"
              >
                <Speaker class="h-3 w-3" />
                音箱 · AirPlay
              </div>
              <button
                v-for="item in airplayTargets"
                :key="item.key"
                class="w-full flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors"
                :class="connectingKey === item.key
                  ? 'border-[#EC4141]/30 bg-[#EC4141]/5'
                  : isAirplaySelected(item)
                    ? 'border-[#EC4141]/50 bg-[#EC4141]/10'
                    : 'border-gray-200/50 bg-white/40 hover:border-[#EC4141]/30 hover:bg-white/70 dark:border-white/8 dark:bg-white/5 dark:hover:bg-white/10'"
                :disabled="!!connectingKey"
                @click="connect(item)"
              >
                <div class="flex items-center justify-center w-9 h-9 rounded-full bg-gray-100 dark:bg-white/8 shrink-0">
                  <Speaker class="h-4.5 w-4.5" :class="isAirplaySelected(item) ? 'text-[#EC4141]' : 'text-gray-500 dark:text-white/50'" />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium text-gray-800 dark:text-white/85 truncate">
                    {{ item.name }}
                  </div>
                  <div class="text-[10px] text-gray-400 dark:text-white/35 truncate">
                    {{ isAirplaySelected(item) ? '已连接 · 点按断开' : item.sub }}
                  </div>
                </div>
                <Loader2 v-if="connectingKey === item.key" class="h-4 w-4 animate-spin text-[#EC4141]" />
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
