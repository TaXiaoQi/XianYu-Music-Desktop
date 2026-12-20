<script setup lang="ts">
import { computed } from 'vue';
import { FileCode2, Puzzle, RefreshCw } from 'lucide-vue-next';
import { useSettings } from '../../../features/settings/useSettings';
import SettingHint from '../SettingHint.vue';

type PluginSettingKey = 'autoUpdateOnStartup' | 'lazyLoad' | 'skipVersionCheck';

const { settings, patchSettings } = useSettings();

const pluginSettings = computed(() => settings.value.plugins);
function togglePluginSetting(key: PluginSettingKey) {
  patchSettings({
    plugins: { [key]: !pluginSettings.value[key] },
  });
}
</script>

<template>
  <section class="space-y-3">
    <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
      <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
      插件设置
    </h2>
    <div class="overflow-hidden rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
      <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
        <div class="flex items-center gap-3 min-w-0">
          <RefreshCw class="h-4 w-4 text-gray-400 shrink-0" />
          <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">启动时自动更新插件</p>
        </div>
        <div class="flex items-center gap-3">
          <SettingHint severity="warning" text="软件启动时自动检查并安装插件更新" />
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': pluginSettings.autoUpdateOnStartup }"
            @click="togglePluginSetting('autoUpdateOnStartup')"
          ></button>
        </div>
      </div>
      <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
        <div class="flex items-center gap-3 min-w-0">
          <Puzzle class="h-4 w-4 text-gray-400 shrink-0" />
          <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">插件懒加载</p>
        </div>
        <div class="flex items-center gap-3">
          <SettingHint text="首次使用时才初始化插件，加快启动速度" />
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': pluginSettings.lazyLoad }"
            @click="togglePluginSetting('lazyLoad')"
          ></button>
        </div>
      </div>
      <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
        <div class="flex items-center gap-3 min-w-0">
          <FileCode2 class="h-4 w-4 text-gray-400 shrink-0" />
          <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">安装时不校验版本</p>
        </div>
        <div class="flex items-center gap-3">
          <SettingHint severity="warning" text="允许安装相同或更低版本的插件" />
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': pluginSettings.skipVersionCheck }"
            @click="togglePluginSetting('skipVersionCheck')"
          ></button>
        </div>
      </div>
    </div>
  </section>
</template>
