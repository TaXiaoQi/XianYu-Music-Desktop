<script setup lang="ts">
import { Check } from 'lucide-vue-next';
import { computed, ref, watch } from 'vue';
import { useSettingsThemeControls } from '../../../composables/useSettingsThemeControls';
import CustomColorPicker from '../CustomColorPicker.vue';

const props = defineProps<{
  open: boolean;
  /** SettingsTheme 顶部的文案字典（TEXT，取 accent 相关键） */
  text: Record<string, string>;
  presets: Array<{ label: string; value: string }>;
}>();

const emit = defineEmits<{ (e: 'update:open', open: boolean): void }>();

const { theme, setAccentColor } = useSettingsThemeControls();

// 自定义取色器只改草稿，点「应用」才真正生效
const customAccentDraft = ref(theme.value.accentColor);

watch(() => props.open, (open) => {
  if (open) customAccentDraft.value = theme.value.accentColor;
});

const canApplyCustomAccent = computed(
  () => customAccentDraft.value.toUpperCase() !== theme.value.accentColor.toUpperCase(),
);

const applyCustomAccent = () => {
  if (!canApplyCustomAccent.value) return;
  setAccentColor(customAccentDraft.value);
};

const commitAccentColor = (event: Event) => {
  const input = event.target as HTMLInputElement;
  const raw = input.value.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    customAccentDraft.value = `#${raw.toUpperCase()}`;
  }
  input.value = customAccentDraft.value;
};
</script>

<template>
    <Teleport to="body">
        <Transition name="modal-pop">
          <div
            v-if="open"
            class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/30 backdrop-blur-sm"
            @click.self="emit('update:open', false)"
          >
            <div class="modal-content bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-[420px] overflow-hidden">
              <div class="px-4 py-3 border-b border-gray-100 dark:border-gray-800 flex justify-between items-center">
                <h3 class="font-bold text-gray-800 dark:text-gray-200 text-sm">{{ text.accentTitle }}</h3>
                <button
                  @click="emit('update:open', false)"
                  class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >✕</button>
              </div>
              <div class="p-4">
                <div class="grid grid-cols-4 gap-3">
          <button
            v-for="preset in presets"
            :key="preset.value"
            type="button"
            class="group flex min-w-0 flex-col items-center gap-2 rounded-xl border px-2 py-3 transition-all"
            :class="theme.accentColor === preset.value
              ? 'border-[#EC4141] bg-[#EC4141]/8 shadow-sm'
              : 'border-gray-200/50 bg-white/25 hover:-translate-y-0.5 hover:border-[#EC4141]/40 hover:bg-white/40 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10'"
            :aria-pressed="theme.accentColor === preset.value"
            @click="setAccentColor(preset.value)"
          >
            <span
              class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white shadow-sm ring-1 ring-black/10 transition-transform group-hover:scale-110 dark:ring-white/20"
              :style="{ backgroundColor: preset.value }"
            >
              <Check
                v-if="theme.accentColor === preset.value"
                class="h-4 w-4 text-white drop-shadow"
                :stroke-width="3"
                aria-hidden="true"
              />
            </span>
            <span class="w-full text-center text-[11px] font-medium text-gray-600 dark:text-white/60">
              {{ preset.label }}
            </span>
          </button>
        </div>

        <!-- 分隔：自定义颜色 -->
        <div class="mt-5 flex items-center gap-3">
          <span class="h-px flex-1 bg-gray-200/60 dark:bg-white/10"></span>
          <span class="text-xs font-medium text-gray-400 dark:text-white/40">{{ text.accentCustom }}</span>
          <span class="h-px flex-1 bg-gray-200/60 dark:bg-white/10"></span>
        </div>

        <!-- 内嵌取色器：只改草稿，点「应用」生效 -->
        <CustomColorPicker
          inline
          :model-value="customAccentDraft"
          :is-open="false"
          @update:model-value="customAccentDraft = $event"
        />

        <div class="mt-4 flex items-center gap-3">
          <span
            class="h-9 w-12 shrink-0 rounded-xl border border-black/10 shadow-sm dark:border-white/15"
            :style="{ backgroundColor: customAccentDraft }"
          ></span>
          <input
            :value="customAccentDraft"
            type="text"
            maxlength="7"
            spellcheck="false"
            class="h-9 min-w-0 flex-1 rounded-lg border border-black/10 bg-white/45 px-3 font-mono text-xs uppercase text-gray-800 outline-none transition focus:border-[#EC4141]/50 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100"
            placeholder="#EC4141"
            @change="commitAccentColor"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          />
          <button
            type="button"
            class="h-9 shrink-0 rounded-lg bg-[#EC4141] px-6 text-xs font-medium text-white shadow-sm transition hover:bg-[#d13b3b] active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!canApplyCustomAccent"
            @click="applyCustomAccent"
          >
            {{ text.accentApply }}
          </button>
        </div>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>
</template>
