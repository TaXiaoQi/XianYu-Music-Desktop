<script setup lang="ts">
import { Check, ChevronDown } from 'lucide-vue-next';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from '../../../features/i18n';
import { useSettingsThemeControls } from '../../../composables/useSettingsThemeControls';

const { isEnglish } = useI18n();

const props = defineProps<{
  /** SettingsTheme 顶部的文案字典（TEXT） */
  text: Record<string, string>;
}>();

const {
  playerDetailCoverBehavior,
  setPlayerDetailCoverBehavior,
  playerDetailStyle,
  setPlayerDetailStyle,
  playerDetailVinylMaterial,
  setPlayerDetailVinylMaterial,
  playerDetailVinylPlatterStyle,
  setPlayerDetailVinylPlatterStyle,
  playerDetailMeshBackground,
  setPlayerDetailMeshBackground,
  playerDetailMeshAntiAlias,
  setPlayerDetailMeshAntiAlias,
  lyricBlur,
  setLyricBlur,
} = useSettingsThemeControls();

// ---- 歌词页封面选择（自定义弹窗，替代原生 <select>） ----
const COVER_OPTIONS = computed<Array<{ value: 'show' | 'hide' | 'remember'; label: string }>>(() => [
  { value: 'show', label: props.text.playerDetailCoverShow },
  { value: 'hide', label: props.text.playerDetailCoverHide },
  { value: 'remember', label: props.text.playerDetailCoverRemember },
]);

const selectedCoverOption = computed(() =>
  COVER_OPTIONS.value.find((option) => option.value === playerDetailCoverBehavior.value),
);

const coverTriggerRef = ref<HTMLElement | null>(null);
const coverMenuRef = ref<HTMLElement | null>(null);
const isCoverMenuOpen = ref(false);
const coverMenuStyle = ref<Record<string, string>>({});

async function toggleCoverMenu() {
  isCoverMenuOpen.value = !isCoverMenuOpen.value;
  if (isCoverMenuOpen.value) {
    await nextTick();
    updateCoverMenuPosition();
  }
}

function closeCoverMenu() {
  isCoverMenuOpen.value = false;
}

function updateCoverMenuPosition() {
  const trigger = coverTriggerRef.value;
  if (!trigger) return;

  const rect = trigger.getBoundingClientRect();
  const viewportPadding = 16;
  const gap = 8;
  const menuWidth = Math.max(rect.width, 176);
  const menuHeight = 160;

  let left = rect.right - menuWidth;
  left = Math.min(left, window.innerWidth - viewportPadding - menuWidth);
  left = Math.max(viewportPadding, left);

  const availableBelow = window.innerHeight - rect.bottom - viewportPadding;
  const shouldOpenUpward = availableBelow < menuHeight && rect.top - viewportPadding > menuHeight;

  coverMenuStyle.value = shouldOpenUpward
    ? {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(window.innerHeight - rect.top + gap)}px`,
        width: `${Math.round(menuWidth)}px`,
      }
    : {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        top: `${Math.round(rect.bottom + gap)}px`,
        width: `${Math.round(menuWidth)}px`,
      };
}

function handleCoverSelect(value: 'show' | 'hide' | 'remember') {
  setPlayerDetailCoverBehavior(value);
  closeCoverMenu();
}

// ---- 播放详情页样式选择（复用封面下拉的自定义弹窗模式） ----
/** 底座材质选项：色板用 CSS 渐变近拟实物，与 PlayerDetailVinyl 里的材质样式对应 */
const VINYL_MATERIAL_OPTIONS = computed(() => [
  {
    value: 'light' as const,
    label: props.text.playerDetailVinylMaterialLight,
    swatch: 'linear-gradient(150deg, #f4f5f7 0%, #c9ccd2 100%)',
  },
  {
    value: 'matte' as const,
    label: props.text.playerDetailVinylMaterialMatte,
    swatch: 'linear-gradient(150deg, #2c2d33 0%, #17181d 100%)',
  },
  {
    value: 'oak' as const,
    label: props.text.playerDetailVinylMaterialOak,
    swatch: 'linear-gradient(150deg, #c1945c 0%, #7f5934 100%)',
  },
  {
    value: 'marble' as const,
    label: props.text.playerDetailVinylMaterialMarble,
    swatch: 'linear-gradient(150deg, #f2f0ec 0%, #c6c3bc 100%)',
  },
]);
const VINYL_PLATTER_STYLE_OPTIONS = computed(() => [
  {
    value: 'metal' as const,
    label: props.text.playerDetailVinylPlatterStyleMetal,
    swatch: 'conic-gradient(from 20deg, #f5f7fa, #8d949e, #e7ebef, #7b838e, #f5f7fa)',
  },
  {
    value: 'vinyl' as const,
    label: props.text.playerDetailVinylPlatterStyleVinyl,
    swatch: 'repeating-radial-gradient(circle, #17181d 0 2px, #30323a 2px 3px, #0b0c0f 3px 5px)',
  },
]);
const STYLE_OPTIONS = computed<Array<{ value: 'classic' | 'vinyl'; label: string }>>(() => [
  { value: 'classic', label: props.text.playerDetailStyleClassic },
  { value: 'vinyl', label: props.text.playerDetailStyleVinyl },
]);

const selectedStyleOption = computed(() =>
  STYLE_OPTIONS.value.find((option) => option.value === playerDetailStyle.value),
);

const styleTriggerRef = ref<HTMLElement | null>(null);
const styleMenuRef = ref<HTMLElement | null>(null);
const isStyleMenuOpen = ref(false);
const styleMenuStyle = ref<Record<string, string>>({});

async function toggleStyleMenu() {
  isStyleMenuOpen.value = !isStyleMenuOpen.value;
  if (isStyleMenuOpen.value) {
    await nextTick();
    updateStyleMenuPosition();
  }
}

function closeStyleMenu() {
  isStyleMenuOpen.value = false;
}

function updateStyleMenuPosition() {
  const trigger = styleTriggerRef.value;
  if (!trigger) return;

  const rect = trigger.getBoundingClientRect();
  const viewportPadding = 16;
  const gap = 8;
  const menuWidth = Math.max(rect.width, 176);
  const menuHeight = 120;

  let left = rect.right - menuWidth;
  left = Math.min(left, window.innerWidth - viewportPadding - menuWidth);
  left = Math.max(viewportPadding, left);

  const availableBelow = window.innerHeight - rect.bottom - viewportPadding;
  const shouldOpenUpward = availableBelow < menuHeight && rect.top - viewportPadding > menuHeight;

  styleMenuStyle.value = shouldOpenUpward
    ? {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(window.innerHeight - rect.top + gap)}px`,
        width: `${Math.round(menuWidth)}px`,
      }
    : {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        top: `${Math.round(rect.bottom + gap)}px`,
        width: `${Math.round(menuWidth)}px`,
      };
}

function handleStyleSelect(value: 'classic' | 'vinyl') {
  setPlayerDetailStyle(value);
  closeStyleMenu();
}

function handlePointerDownOutside(event: MouseEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (coverTriggerRef.value?.contains(target)) return;
  if (coverMenuRef.value?.contains(target)) return;
  closeCoverMenu();
  if (styleTriggerRef.value?.contains(target)) return;
  if (styleMenuRef.value?.contains(target)) return;
  closeStyleMenu();
}

function handleCoverEscape(event: KeyboardEvent) {
  if (event.key === 'Escape') closeStyleMenu();
  if (event.key === 'Escape') closeCoverMenu();
}

function handleCoverViewportChange() {
  if (isCoverMenuOpen.value) updateCoverMenuPosition();
  if (isStyleMenuOpen.value) updateStyleMenuPosition();
}

onMounted(() => {
  window.addEventListener('mousedown', handlePointerDownOutside);
  window.addEventListener('keydown', handleCoverEscape);
  window.addEventListener('resize', handleCoverViewportChange);
  document.addEventListener('scroll', handleCoverViewportChange, true);
});

onUnmounted(() => {
  window.removeEventListener('mousedown', handlePointerDownOutside);
  window.removeEventListener('keydown', handleCoverEscape);
  window.removeEventListener('resize', handleCoverViewportChange);
  document.removeEventListener('scroll', handleCoverViewportChange, true);
});
</script>

<template>
    <section class="space-y-3">
      <h2 class="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200">
        <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
        {{ isEnglish ? 'Playback page' : '播放页设置' }}
      </h2>

      <div class="overflow-hidden rounded-2xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
      <label class="relative flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
        <span class="min-w-0">
          <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailCoverLabel }}</span>
          <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailCoverHint }}</span>
        </span>
        <button
          ref="coverTriggerRef"
          type="button"
          class="cover-select-trigger flex h-9 w-44 shrink-0 items-center justify-between gap-2 rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-700 transition hover:bg-white/70 focus:border-[#EC4141]/50 focus:outline-none focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-200 dark:hover:bg-white/[0.15]"
          :class="isCoverMenuOpen ? 'cover-select-trigger--open' : ''"
          @click="toggleCoverMenu"
        >
          <span class="truncate">{{ selectedCoverOption?.label }}</span>
          <ChevronDown class="h-4 w-4 shrink-0 text-gray-400 transition-transform dark:text-gray-500" :class="isCoverMenuOpen ? 'rotate-180' : ''" aria-hidden="true" />
        </button>

        <Teleport to="body">
          <Transition name="cover-select-menu">
            <div
              v-if="isCoverMenuOpen"
              ref="coverMenuRef"
              class="cover-select-menu"
              :style="coverMenuStyle"
              @click.stop
              @mousedown.stop
            >
              <div class="cover-select-list">
                <button
                  v-for="option in COVER_OPTIONS"
                  :key="option.value"
                  type="button"
                  class="cover-select-option"
                  :class="playerDetailCoverBehavior === option.value ? 'cover-select-option--active' : ''"
                  @click="handleCoverSelect(option.value)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
                  <Check v-if="playerDetailCoverBehavior === option.value" class="h-4 w-4 shrink-0" />
                </button>
              </div>
            </div>
          </Transition>
        </Teleport>
      </label>

      <label class="relative flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
        <span class="min-w-0">
          <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailStyleLabel }}</span>
          <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailStyleHint }}</span>
        </span>
        <button
          ref="styleTriggerRef"
          type="button"
          class="cover-select-trigger flex h-9 w-44 shrink-0 items-center justify-between gap-2 rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-700 transition hover:bg-white/70 focus:border-[#EC4141]/50 focus:outline-none focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-200 dark:hover:bg-white/[0.15]"
          :class="isStyleMenuOpen ? 'cover-select-trigger--open' : ''"
          @click="toggleStyleMenu"
        >
          <span class="truncate">{{ selectedStyleOption?.label }}</span>
          <ChevronDown class="h-4 w-4 shrink-0 text-gray-400 transition-transform dark:text-gray-500" :class="isStyleMenuOpen ? 'rotate-180' : ''" aria-hidden="true" />
        </button>

        <Teleport to="body">
          <Transition name="cover-select-menu">
            <div
              v-if="isStyleMenuOpen"
              ref="styleMenuRef"
              class="cover-select-menu"
              :style="styleMenuStyle"
              @click.stop
              @mousedown.stop
            >
              <div class="cover-select-list">
                <button
                  v-for="option in STYLE_OPTIONS"
                  :key="option.value"
                  type="button"
                  class="cover-select-option"
                  :class="playerDetailStyle === option.value ? 'cover-select-option--active' : ''"
                  @click="handleStyleSelect(option.value)"
                >
                  <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
                  <Check v-if="playerDetailStyle === option.value" class="h-4 w-4 shrink-0" />
                </button>
              </div>
            </div>
          </Transition>
        </Teleport>
      </label>
    <div
      v-if="playerDetailStyle === 'vinyl'"
      class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10"
    >
      <span class="min-w-0">
        <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailVinylMaterialLabel }}</span>
        <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailVinylMaterialHint }}</span>
      </span>
      <div class="grid shrink-0 grid-cols-4 gap-1.5">
        <button
          v-for="option in VINYL_MATERIAL_OPTIONS"
          :key="option.value"
          type="button"
          class="flex w-[62px] flex-col items-center gap-1.5 rounded-lg border px-1.5 py-1.5 transition-all"
          :class="playerDetailVinylMaterial === option.value
            ? 'border-[#EC4141] bg-[#EC4141]/8 shadow-sm'
            : 'border-gray-200/40 bg-white/20 hover:border-[#EC4141]/40 hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:hover:border-white/10 dark:hover:bg-white/10'"
          @click="setPlayerDetailVinylMaterial(option.value)"
        >
          <span class="h-4 w-4 rounded-full ring-1 ring-black/15 dark:ring-white/15" :style="{ background: option.swatch }" />
          <span class="text-[11px] font-medium text-gray-700 dark:text-gray-200">{{ option.label }}</span>
        </button>
      </div>
    </div>
    <div
      v-if="playerDetailStyle === 'vinyl'"
      class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10"
    >
      <span class="min-w-0">
        <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailVinylPlatterStyleLabel }}</span>
        <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailVinylPlatterStyleHint }}</span>
      </span>
      <div class="grid shrink-0 grid-cols-2 gap-1.5">
        <button
          v-for="option in VINYL_PLATTER_STYLE_OPTIONS"
          :key="option.value"
          type="button"
          class="flex w-[76px] flex-col items-center gap-1.5 rounded-lg border px-1.5 py-1.5 transition-all"
          :class="playerDetailVinylPlatterStyle === option.value
            ? 'border-[#EC4141] bg-[#EC4141]/8 shadow-sm'
            : 'border-gray-200/40 bg-white/20 hover:border-[#EC4141]/40 hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:hover:border-white/10 dark:hover:bg-white/10'"
          @click="setPlayerDetailVinylPlatterStyle(option.value)"
        >
          <span class="h-4 w-4 rounded-full ring-1 ring-black/15 dark:ring-white/15" :style="{ background: option.swatch }" />
          <span class="text-[11px] font-medium text-gray-700 dark:text-gray-200">{{ option.label }}</span>
        </button>
      </div>
    </div>

      <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
        <span class="min-w-0">
          <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailMeshBackgroundLabel }}</span>
          <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailMeshBackgroundHint }}</span>
        </span>
        <button
          type="button"
          class="glass-switch"
          :class="{ 'is-checked': playerDetailMeshBackground }"
          @click="setPlayerDetailMeshBackground(!playerDetailMeshBackground)"
        ></button>
      </div>
      <div
        v-if="playerDetailMeshBackground"
        class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10"
      >
        <span class="min-w-0">
          <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.playerDetailMeshAntiAliasLabel }}</span>
          <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.playerDetailMeshAntiAliasHint }}</span>
        </span>
        <button
          type="button"
          class="glass-switch"
          :class="{ 'is-checked': playerDetailMeshAntiAlias }"
          @click="setPlayerDetailMeshAntiAlias(!playerDetailMeshAntiAlias)"
        ></button>
      </div>
      <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
        <span class="min-w-0">
          <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ text.lyricBlurLabel }}</span>
          <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ text.lyricBlurHint }}</span>
        </span>
        <button
          type="button"
          class="glass-switch"
          :class="{ 'is-checked': lyricBlur }"
          @click="setLyricBlur(!lyricBlur)"
        ></button>
      </div>
      </div>
    </section>
</template>

<style scoped>
/* ---- 歌词页封面 inline 下拉面板 ---- */
.cover-select-trigger {
  cursor: pointer;
}

.cover-select-trigger--open {
  border-color: rgba(236, 65, 65, 0.5);
  box-shadow: 0 0 0 3px rgba(236, 65, 65, 0.1);
}

.cover-select-menu {
  overflow: hidden;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.5);
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.16), 0 8px 20px rgba(15, 23, 42, 0.08);
  backdrop-filter: blur(20px) saturate(160%);
  -webkit-backdrop-filter: blur(20px) saturate(160%);
  z-index: 120;
}

.dark .cover-select-menu {
  background: rgba(43, 43, 43, 0.9);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.34), 0 8px 20px rgba(0, 0, 0, 0.24);
}

.cover-select-list {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cover-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: 10px;
  text-align: left;
  font-size: 13px;
  font-weight: 500;
  color: rgb(55 65 81);
  background: transparent;
  cursor: pointer;
  transition:
    border-color 150ms ease,
    background-color 150ms ease,
    color 150ms ease,
    transform 150ms ease;
}

.dark .cover-select-option {
  color: rgba(255, 255, 255, 0.86);
}

.cover-select-option:hover {
  border-color: rgba(236, 65, 65, 0.16);
  background: rgba(236, 65, 65, 0.06);
  color: rgb(17 24 39);
}

.dark .cover-select-option:hover {
  border-color: rgba(236, 65, 65, 0.22);
  background: rgba(236, 65, 65, 0.1);
  color: rgba(255, 255, 255, 0.98);
}

.cover-select-option--active,
.cover-select-option--active:hover {
  border-color: rgba(236, 65, 65, 0.2);
  background: linear-gradient(180deg, rgba(236, 65, 65, 0.12), rgba(236, 65, 65, 0.06));
  color: #ec4141;
}

.dark .cover-select-option--active,
.dark .cover-select-option--active:hover {
  border-color: rgba(236, 65, 65, 0.28);
  background: linear-gradient(180deg, rgba(236, 65, 65, 0.18), rgba(236, 65, 65, 0.08));
  color: #ff9a9a;
}

.cover-select-menu-enter-active,
.cover-select-menu-leave-active {
  transition: opacity 160ms ease, transform 180ms cubic-bezier(0.16, 1, 0.3, 1);
  transform-origin: top right;
}

.cover-select-menu-enter-from,
.cover-select-menu-leave-to {
  opacity: 0;
  transform: translateY(-8px) scale(0.96);
}
</style>
