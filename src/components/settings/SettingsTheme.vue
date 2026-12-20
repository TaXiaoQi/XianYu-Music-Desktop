<script setup lang="ts">
import { Check, ChevronDown, ChevronRight } from 'lucide-vue-next';
import { computed, defineAsyncComponent, ref } from 'vue';
import { useSettingsThemeControls } from '../../composables/useSettingsThemeControls';
import { IS_MACOS_PLATFORM } from '../../composables/windowMaterial';
import { skinModalOriginalTheme } from '../../composables/useCustomThemeModal';
import { useInlineSelectDropdown } from '../../composables/useInlineSelectDropdown';
import { useI18n } from '../../features/i18n';
import ThemeGallery from './ThemeGallery.vue';
import SettingHint from './SettingHint.vue';
import RangeSlider from '../common/RangeSlider.vue';
import ThemePlayerDetailSection from './themeSettings/ThemePlayerDetailSection.vue';
import ThemeAccentColorModal from './themeSettings/ThemeAccentColorModal.vue';

const { isEnglish, t } = useI18n();

const SettingsSidebar = defineAsyncComponent(() => import('./SettingsSidebar.vue'));
const SettingsFooterLayout = defineAsyncComponent(() => import('./SettingsFooterLayout.vue'));
const SettingsTopBarLayout = defineAsyncComponent(() => import('./SettingsTopBarLayout.vue'));

const TEXT = computed(() => isEnglish.value ? {
  paletteTitle: 'Color Scheme',
  darkScheme: 'Dark',
  lightScheme: 'Light',
  systemScheme: 'Use System Setting',
  customEmoji: '🎨',
  customTitle: 'Custom Skin',
  customHint: 'Use an image, overlay, and foreground styles',
  customShort: 'Custom',
  accentTitle: 'Accent Color',
  accentHint: 'Used for buttons, selections, and interface accents',
  accentCustom: 'Custom Color',
  accentHex: 'HEX Value',
  accentReset: 'Reset to Default',
  accentApply: 'Apply',
  playerDetailCoverTitle: 'Lyrics Page Cover',
  playerDetailCoverHint: 'Choose what to show whenever the Now Playing page opens',
  playerDetailCoverLabel: 'When opening the Now Playing page',
  playerDetailCoverShow: 'Always Show Cover',
  playerDetailCoverHide: 'Always Hide Cover',
  playerDetailCoverRemember: 'Remember Last Choice',
  playerDetailStyleTitle: 'Now Playing Page Style',
  playerDetailStyleHint: 'Choose the layout skin of the Now Playing page',
  playerDetailStyleLabel: 'Cover style',
  playerDetailStyleClassic: 'Classic',
  playerDetailStyleVinyl: 'Vinyl Record',
  playerDetailVinylMaterialLabel: 'Plinth material',
  playerDetailVinylMaterialHint: 'Base finish of the turntable plinth',
  playerDetailVinylMaterialLight: 'Light gray',
  playerDetailVinylMaterialMatte: 'Matte',
  playerDetailVinylMaterialOak: 'Oak',
  playerDetailVinylMaterialMarble: 'Marble',
  playerDetailVinylPlatterStyleLabel: 'Outer platter style',
  playerDetailVinylPlatterStyleHint: 'Choose the finish of the rotating outer platter',
  playerDetailVinylPlatterStyleMetal: 'Metal sheen',
  playerDetailVinylPlatterStyleVinyl: 'Classic vinyl',
  playerDetailMeshBackgroundTitle: 'Polygon Flow Background',
  playerDetailMeshBackgroundHint: 'Generate randomly-shaped drifting polygons from the cover',
  playerDetailMeshBackgroundLabel: 'Use polygon flow background',
  playerDetailMeshAntiAliasLabel: 'Smooth polygon edges',
  playerDetailMeshAntiAliasHint: 'Anti-alias polygon edges and render at a higher resolution: smoother, crisper edges at a higher GPU cost',
  lyricBlurLabel: 'Lyric Blur Effect',
  lyricBlurHint: 'Blur inactive lyric lines like Apple Music. Turn off to keep all lyrics sharp.',
  dynamicTitle: 'Dynamic Background',
  dynamicHint: 'Changes with the album cover',
  dynamicOff: 'Off',
  dynamicFlow: 'Flowing Light',
  dynamicBlur: 'Static Blur',
  dynamicDisabledHint: 'Dynamic backgrounds are disabled while a custom skin or window material is active.',
  windowMaterialTitle: 'Window Material',
  materialPresetTitle: 'Theme Material',
  materialFlowDynamic: 'Dynamic Flow',
  materialFlowStatic: 'Static Flow',
  materialAcrylic: 'Acrylic',
  materialMica: 'Mica',
  materialFrosted: 'Frosted Glass',
  materialSidebar: 'Sidebar Glass',
  materialHud: 'HUD Glass',
  materialLiquid: 'Liquid Glass',
  windowMaterialBlur: 'Acrylic Blur',
  windowMaterialUnsupportedHint: 'Supported on Windows 10 and 11 only.',
  windowMaterialTransparencyHint: 'Enable transparency effects in Windows settings first.',
  windowMaterialConflictHint: 'Available after turning off the dynamic background or custom skin.',
  windowMaterialWin11Only: 'Windows 11 only',
  windowMaterialMacOnly: 'macOS only. Liquid Glass requires macOS 26 or later and falls back automatically on older versions.',
  keepWindowMaterialOnBlur: 'Keep Material When Unfocused',
  keepWindowMaterialOnBlurHint: 'Keep the current material effect when the window loses focus whenever possible.',
  trayMenuTitle: 'Tray Menu',
  customTrayMenu: 'Tray Style',
  customTrayMenuHint: 'Use the tray menu drawn by XianYu Music, or switch back to the native system menu.',
  customTrayMenuOn: 'Custom',
  customTrayMenuOff: 'System Native',
  leaderboardTitle: 'Home Leaderboard',
  leaderboardEnable: 'Show the listening leaderboard on Home',
  leaderboardHint: 'Turn this off to hide the listening leaderboard from Home.',
  switchStyleTitle: 'Component Style',
  useGlassSwitch: 'Liquid Glass Switches',
  useGlassSwitchHint: 'Enable translucent glassmorphic refraction and sheen sweep for switches. Turn this off to use classic flat style.',
  squareEntry: 'Theme Center',
} : {
  paletteTitle: '配色方案',
  darkScheme: '深色',
  lightScheme: '浅色',
  systemScheme: '跟随系统',
  customEmoji: '🎨',
  customTitle: '自定义皮肤',
  customHint: '使用图片、遮罩和前景样式',
  customShort: '自定义',
  accentTitle: '主题色',
  accentHint: '用于按钮、选中状态和界面强调元素',
  accentCustom: '自定义颜色',
  accentHex: 'HEX 色值',
  accentReset: '恢复默认',
  accentApply: '应用',
  playerDetailCoverTitle: '歌词页封面',
  playerDetailCoverHint: '设置每次打开播放详情页时的默认展示方式',
  playerDetailCoverLabel: '打开播放详情页时',
  playerDetailCoverShow: '始终展示封面',
  playerDetailCoverHide: '始终隐藏封面',
  playerDetailCoverRemember: '跟随上次选择',
  playerDetailStyleTitle: '播放详情页样式',
  playerDetailStyleHint: '选择播放详情页的外观皮肤',
  playerDetailStyleLabel: '封面样式',
  playerDetailStyleClassic: '经典',
  playerDetailStyleVinyl: '黑胶唱片',
  playerDetailVinylMaterialLabel: '底座材质',
  playerDetailVinylMaterialHint: '写实唱机座体的饰面',
  playerDetailVinylMaterialLight: '浅灰',
  playerDetailVinylMaterialMatte: '哑光',
  playerDetailVinylMaterialOak: '橡木',
  playerDetailVinylMaterialMarble: '大理石',
  playerDetailVinylPlatterStyleLabel: '外圈转盘样式',
  playerDetailVinylPlatterStyleHint: '选择旋转外圈的材质外观',
  playerDetailVinylPlatterStyleMetal: '金属光泽',
  playerDetailVinylPlatterStyleVinyl: '经典黑胶',
  playerDetailMeshBackgroundTitle: '多边形流光背景',
  playerDetailMeshBackgroundHint: '由封面色场生成随机边数、缓慢漂移的多边形',
  playerDetailMeshBackgroundLabel: '使用多边形流光背景',
  playerDetailMeshAntiAliasLabel: '边缘抗锯齿',
  playerDetailMeshAntiAliasHint: '平滑多边形边界并按更高分辨率渲染：边缘更顺滑锐利，GPU 占用更高',
  lyricBlurLabel: '歌词模糊效果',
  lyricBlurHint: '非活跃歌词行呈 Apple Music 式模糊；关闭后歌词保持清晰。',
  dynamicTitle: '动态背景',
  dynamicHint: '跟随封面变化',
  dynamicOff: '关闭',
  dynamicFlow: '流光',
  dynamicBlur: '静态模糊',
  dynamicDisabledHint: '自定义皮肤或窗口材质启用时，动态背景会自动停用。',
  windowMaterialTitle: '窗口材质',
  materialPresetTitle: '主题材质',
  materialFlowDynamic: '动态流光',
  materialFlowStatic: '静态流光',
  materialAcrylic: '亚克力',
  materialMica: '云母',
  materialFrosted: '毛玻璃',
  materialSidebar: '侧栏玻璃',
  materialHud: 'HUD 深色玻璃',
  materialLiquid: '液态玻璃',
  windowMaterialBlur: '毛玻璃',
  windowMaterialUnsupportedHint: '仅 Windows 10 / 11 支持。',
  windowMaterialTransparencyHint: '需在系统设置中开启透明效果后才可用。',
  windowMaterialConflictHint: '关闭动态背景或自定义皮肤后可用。',
  windowMaterialWin11Only: '仅 Windows 11 支持',
  windowMaterialMacOnly: '仅 macOS 支持；液态玻璃需 macOS 26 及以上，旧版本会自动降级为毛玻璃。',
  keepWindowMaterialOnBlur: '失焦保持材质',
  keepWindowMaterialOnBlurHint: '开启后窗口失焦时仍会尝试保持当前材质效果。',
  trayMenuTitle: '托盘菜单',
  customTrayMenu: '托盘样式',
  customTrayMenuHint: '使用弦予音乐绘制的托盘菜单，或切换回系统原生菜单。',
  customTrayMenuOn: '自定义',
  customTrayMenuOff: '系统原生',
  leaderboardTitle: '首页排行榜',
  leaderboardEnable: '是否在首页展示听歌排行榜',
  leaderboardHint: '关闭后首页将不再显示听歌排行榜。',
  switchStyleTitle: '组件样式',
  useGlassSwitch: '液态玻璃按钮效果',
  useGlassSwitchHint: '开启后全软件开关呈现晶莹透光玻璃折射与流光动画；关闭后切回经典极简风格。',
  squareEntry: '主题中心',
});

const FLOW_TEXT = computed(() => isEnglish.value ? {
  panelTitle: 'Flowing Light Tuning',
  colorBoost: 'Color Intensity',
  depth: 'Light and Dark Depth',
  speed: 'Flow Speed',
  texture: 'Texture Intensity',
  subtle: 'Subtle',
  vivid: 'Vivid',
  airy: 'Airy',
  deep: 'Deep',
  calm: 'Calm',
  brisk: 'Lively',
  clean: 'Clean',
  textured: 'Textured',
  toggleLabel: 'Expand or collapse Flowing Light tuning',
} : {
  panelTitle: '\u6d41\u5149\u5fae\u8c03',
  colorBoost: '\u8272\u5f69\u5f3a\u5ea6',
  depth: '\u660e\u6697\u6df1\u5ea6',
  speed: '\u6d41\u52a8\u901f\u5ea6',
  texture: '\u7eb9\u7406\u5f3a\u5ea6',
  subtle: '\u67d4\u548c',
  vivid: '\u9c9c\u8273',
  airy: '\u901a\u900f',
  deep: '\u6df1\u9083',
  calm: '\u8212\u7f13',
  brisk: '\u7075\u52a8',
  clean: '\u5e72\u51c0',
  textured: '\u7ec6\u817b',
  toggleLabel: '\u5c55\u5f00\u6216\u6536\u8d77\u6d41\u5149\u5fae\u8c03',
});

const BLUR_TEXT = computed(() => isEnglish.value ? {
  panelTitle: 'Overlay Intensity',
  tint: 'Overlay Opacity',
  clear: 'Clear',
  solid: 'Solid',
  toggleLabel: 'Expand or collapse Static Blur tuning',
} : {
  panelTitle: '\u906e\u7f69\u6d53\u5ea6',
  tint: '\u906e\u7f69\u6d53\u6de1',
  clear: '\u901a\u900f',
  solid: '\u5b9e\u8272',
  toggleLabel: '\u5c55\u5f00\u6216\u6536\u8d77\u6bdb\u73bb\u7483\u5fae\u8c03',
});

const ACCENT_COLOR_PRESETS = computed(() => isEnglish.value ? [
  { label: 'Classic Red', value: '#EC4141' },
  { label: 'Coral', value: '#F9735B' },
  { label: 'Amber', value: '#F59E0B' },
  { label: 'Emerald', value: '#22C55E' },
  { label: 'Cyan', value: '#06B6D4' },
  { label: 'Lake Blue', value: '#3B82F6' },
  { label: 'Iris', value: '#8B5CF6' },
  { label: 'Rose', value: '#EC4899' },
] : [
  { label: '\u7ecf\u5178\u7ea2', value: '#EC4141' },
  { label: '\u73ca\u745a', value: '#F9735B' },
  { label: '\u7425\u73c0', value: '#F59E0B' },
  { label: '\u7fe1\u7fe0', value: '#22C55E' },
  { label: '\u9752\u7eff', value: '#06B6D4' },
  { label: '\u6e56\u84dd', value: '#3B82F6' },
  { label: '\u9e22\u5c3e\u7d2b', value: '#8B5CF6' },
  { label: '\u8537\u8587', value: '#EC4899' },
]);

const {
  theme,
  colorScheme,
  materialMode,
  keepWindowMaterialOnBlur,
  useCustomTrayMenu,
  showLeaderboard,
  isMaterialModeEnvironmentBlocked,
  windowMaterialDisabledReason,
  applyDynamicBgType,
  applyMaterialSetting,
  showFlowTuning,
  setColorScheme,
  openCustomModal,
  setFlowColorBoost,
  setFlowDepth,
  setFlowSpeed,
  setFlowTexture,
  setWindowBlurTint,
  setKeepWindowMaterialOnBlur,
  setUseCustomTrayMenu,
  useGlassSwitch,
  setUseGlassSwitch,
  setShowLeaderboard,
} = useSettingsThemeControls();

const currentAccentLabel = computed(() => {
  const current = theme.value.accentColor.toLowerCase();
  const preset = ACCENT_COLOR_PRESETS.value.find((item) => item.value.toLowerCase() === current);
  return preset?.label ?? TEXT.value.accentCustom;
});

// ---- 配色方案行内下拉（跟随系统/浅色/深色；壁纸模式单出为独立开关） ----
const {
  openId: schemeDropdownId,
  panelRef: schemePanelRef,
  panelStyle: schemePanelStyle,
  registerTrigger: registerSchemeTrigger,
  toggle: toggleSchemeDropdown,
  close: closeSchemeDropdown,
} = useInlineSelectDropdown();

const SCHEME_OPTIONS = computed<Array<{ value: 'system' | 'light' | 'dark'; label: string }>>(() => [
  { value: 'system', label: TEXT.value.systemScheme },
  { value: 'light', label: TEXT.value.lightScheme },
  { value: 'dark', label: TEXT.value.darkScheme },
]);

const currentSchemeLabel = computed(() =>
  SCHEME_OPTIONS.value.find((option) => option.value === colorScheme.value)?.label ?? TEXT.value.systemScheme
);

const selectColorScheme = (value: 'system' | 'light' | 'dark') => {
  setColorScheme(value);
  closeSchemeDropdown();
};

// ---- 组件开关样式行内下拉（经典扁平 / 液态玻璃） ----
const {
  openId: styleDropdownId,
  panelRef: stylePanelRef,
  panelStyle: stylePanelStyle,
  registerTrigger: registerStyleTrigger,
  toggle: toggleStyleDropdown,
  close: closeStyleDropdown,
} = useInlineSelectDropdown();

const SWITCH_STYLE_OPTIONS = computed<Array<{ value: boolean; label: string }>>(() => [
  { value: false, label: t('theme.flatSwitch') },
  { value: true, label: t('theme.glassSwitch') },
]);

const currentSwitchStyleLabel = computed(() =>
  useGlassSwitch.value ? t('theme.glassSwitch') : t('theme.flatSwitch')
);

const selectSwitchStyle = (value: boolean) => {
  setUseGlassSwitch(value);
  closeStyleDropdown();
};

// ---- 主题材质行内下拉（动态背景三档 + 原生窗口材质档位合并） ----
type MaterialPresetValue = 'off' | 'dynamic-flow' | 'dynamic-blur' | 'material-acrylic' | 'material-mica' | 'material-blur' | 'material-sidebar' | 'material-hud' | 'material-liquid';
/** 材质档位去掉 material- 前缀后的原生模式名 */
type PickableMaterialName = 'mica' | 'acrylic' | 'blur' | 'sidebar' | 'hud' | 'liquid';

const {
  openId: materialDropdownId,
  panelRef: materialPanelRef,
  panelStyle: materialPanelStyle,
  registerTrigger: registerMaterialTrigger,
  toggle: toggleMaterialDropdown,
  close: closeMaterialDropdown,
} = useInlineSelectDropdown();

const MATERIAL_OPTIONS = computed<Array<{ value: MaterialPresetValue; label: string }>>(() => {
  const all: Array<{ value: MaterialPresetValue; label: string }> = [
    { value: 'off', label: TEXT.value.dynamicOff },
    { value: 'dynamic-flow', label: TEXT.value.materialFlowDynamic },
    { value: 'dynamic-blur', label: TEXT.value.materialFlowStatic },
    { value: 'material-acrylic', label: TEXT.value.materialAcrylic },
    { value: 'material-mica', label: TEXT.value.materialMica },
    { value: 'material-blur', label: TEXT.value.materialFrosted },
  ];
  // macOS 专属三档只在 mac 平台追加；Windows/Linux 下拉保持原样不受影响
  if (IS_MACOS_PLATFORM) {
    all.push(
      { value: 'material-sidebar', label: TEXT.value.materialSidebar },
      { value: 'material-hud', label: TEXT.value.materialHud },
      { value: 'material-liquid', label: TEXT.value.materialLiquid },
    );
  }
  // 当前系统不支持的材质档位直接不显示（避免用户困惑），但当前生效中的档位保留，
  // 防止「下拉显示关闭、实际材质仍在运行」的状态错乱。
  return all.filter((option) => {
    if (option.value === 'off' || option.value.startsWith('dynamic-')) return true;
    if (option.value === currentMaterialPreset.value) return true;
    return !isMaterialModeEnvironmentBlocked(option.value.replace('material-', '') as PickableMaterialName);
  });
});

const currentMaterialPreset = computed<MaterialPresetValue>(() => {
  if (theme.value.dynamicBgType === 'flow') return 'dynamic-flow';
  if (theme.value.dynamicBgType === 'blur') return 'dynamic-blur';
  if (materialMode.value !== 'none') return `material-${materialMode.value}`;
  return 'off';
});

const currentMaterialLabel = computed(() =>
  MATERIAL_OPTIONS.value.find((option) => option.value === currentMaterialPreset.value)?.label ?? TEXT.value.dynamicOff
);

// ---- 托盘样式行内下拉（自定义 / 系统原生） ----
const {
  openId: trayDropdownId,
  panelRef: trayPanelRef,
  panelStyle: trayPanelStyle,
  registerTrigger: registerTrayTrigger,
  toggle: toggleTrayDropdown,
  close: closeTrayDropdown,
} = useInlineSelectDropdown();

const TRAY_STYLE_OPTIONS = computed<Array<{ value: boolean; label: string }>>(() => [
  { value: true, label: TEXT.value.customTrayMenuOn },
  { value: false, label: TEXT.value.customTrayMenuOff },
]);

const currentTrayStyleLabel = computed(() =>
  useCustomTrayMenu.value ? TEXT.value.customTrayMenuOn : TEXT.value.customTrayMenuOff
);

const selectTrayStyle = (value: boolean) => {
  setUseCustomTrayMenu(value);
  closeTrayDropdown();
};

// 下拉档位禁用判定：流光两档只受自定义配色阻断（材质冲突在选择时自动互斥消化）；
// 原生材质档位只看环境/平台门禁。
const isMaterialPresetDisabled = (value: MaterialPresetValue) => {
  if (value === 'off') return false;
  if (value.startsWith('dynamic-')) return colorScheme.value === 'custom';
  return isMaterialModeEnvironmentBlocked(value.replace('material-', '') as PickableMaterialName);
};

const materialPresetHint = (value: MaterialPresetValue): string => {
  if (value === 'off' || value.startsWith('dynamic-')) {
    return colorScheme.value === 'custom' ? TEXT.value.dynamicDisabledHint : '';
  }
  const mode = value.replace('material-', '') as PickableMaterialName;
  if (!isMaterialModeEnvironmentBlocked(mode)) return '';
  if (windowMaterialDisabledReason.value === 'transparency') return TEXT.value.windowMaterialTransparencyHint;
  if (mode === 'mica' || mode === 'acrylic') return TEXT.value.windowMaterialWin11Only;
  if (mode === 'sidebar' || mode === 'hud' || mode === 'liquid') return TEXT.value.windowMaterialMacOnly;
  return TEXT.value.windowMaterialUnsupportedHint;
};

const selectMaterialPreset = (value: MaterialPresetValue) => {
  if (isMaterialPresetDisabled(value)) return;

  if (value === 'off') {
    applyDynamicBgType('none');
    applyMaterialSetting('none');
    showFlowTuning.value = false;
  } else if (value.startsWith('dynamic-')) {
    applyMaterialSetting('none');
    applyDynamicBgType(value === 'dynamic-flow' ? 'flow' : 'blur');
    showFlowTuning.value = value === 'dynamic-flow';
  } else {
    const mode = value.replace('material-', '') as PickableMaterialName;
    applyDynamicBgType('none');
    applyMaterialSetting(mode);
    showFlowTuning.value = false;
  }

  closeMaterialDropdown();
};

// ---- 主题广场入口（列表与应用在 ThemeGallery.vue 弹层内）----
const squareOpen = ref(false);

const openCustomSkin = () => {
  skinModalOriginalTheme.value = {
    ...theme.value,
    customBackground: { ...theme.value.customBackground },
  };
  setColorScheme('custom');
  openCustomModal();
};

const isAccentModalOpen = ref(false);
</script>

<template>
  <div class="w-full space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300"> 
    <section class="space-y-3">
      <h2 class="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200">
        <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
        {{ isEnglish ? 'Theme' : '主题' }}
      </h2>

      <div class="overflow-hidden rounded-2xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
        <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
          <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.paletteTitle }}</span>
          <button
            type="button"
            :ref="(el) => registerSchemeTrigger('colorScheme', el)"
            class="flex h-9 w-44 shrink-0 items-center justify-between rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-800 outline-none transition hover:bg-white/75 focus:border-[#EC4141]/50 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-100 dark:hover:bg-white/15"
            @click="toggleSchemeDropdown('colorScheme')"
          >
            <span class="truncate">{{ currentSchemeLabel }}</span>
            <ChevronDown
              class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
              :class="schemeDropdownId === 'colorScheme' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
          <span class="min-w-0">
            <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.accentTitle }}</span>
            <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ TEXT.accentHint }}</span>
          </span>
          <button
            type="button"
            class="flex shrink-0 items-center gap-2"
            :aria-label="TEXT.accentTitle"
            @click="isAccentModalOpen = true"
          >
            <span class="text-sm font-medium text-gray-700 dark:text-gray-200">{{ currentAccentLabel }}</span>
            <span
              class="h-6 w-6 rounded-full border-2 border-white shadow-sm ring-1 ring-black/10 transition-transform hover:scale-110 dark:ring-white/20"
              :style="{ backgroundColor: theme.accentColor }"
            ></span>
            <ChevronRight class="h-4 w-4 text-gray-400" aria-hidden="true" />
          </button>
        </div>

        <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
          <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.materialPresetTitle }}</span>
          <button
            type="button"
            :ref="(el) => registerMaterialTrigger('materialPreset', el)"
            class="flex h-9 w-44 shrink-0 items-center justify-between rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-800 outline-none transition hover:bg-white/75 focus:border-[#EC4141]/50 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-100 dark:hover:bg-white/15"
            @click="toggleMaterialDropdown('materialPreset')"
          >
            <span class="truncate">{{ currentMaterialLabel }}</span>
            <ChevronDown
              class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
              :class="materialDropdownId === 'materialPreset' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div
          v-if="materialMode !== 'none'"
          class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10"
        >
          <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.keepWindowMaterialOnBlur }}</span>
          <span class="flex items-center gap-3">
            <SettingHint :text="TEXT.keepWindowMaterialOnBlurHint" />
            <button
              type="button"
              class="glass-switch"
              :class="{ 'is-checked': keepWindowMaterialOnBlur }"
              @click="setKeepWindowMaterialOnBlur(!keepWindowMaterialOnBlur)"
            ></button>
          </span>
        </div>

        <div v-if="theme.dynamicBgType === 'flow'" class="px-4 py-3">
          <div class="mb-3 flex items-center justify-between gap-3">
            <div class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ FLOW_TEXT.panelTitle }}</div>
            <div class="rounded-full bg-[#EC4141]/10 px-2.5 py-1 text-[11px] font-medium text-[#EC4141]">
              {{ theme.flowColorBoost }} / {{ theme.flowDepth }} / {{ theme.flowSpeed }} / {{ theme.flowTexture }}
            </div>
          </div>
          <div class="space-y-4">
            <label class="block">
              <div class="mb-1.5 flex items-center justify-between gap-4">
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ FLOW_TEXT.colorBoost }}</div>
                <div class="text-xs font-medium tabular-nums text-[#EC4141]">{{ theme.flowColorBoost }}</div>
              </div>
              <RangeSlider
                :model-value="theme.flowColorBoost"
                :min="0"
                :max="100"
                :step="1"
                variant="brand"
                @update:model-value="setFlowColorBoost"
              />
              <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500 dark:text-white/50">
                <span>{{ FLOW_TEXT.subtle }}</span>
                <span>{{ FLOW_TEXT.vivid }}</span>
              </div>
            </label>
            <label class="block">
              <div class="mb-1.5 flex items-center justify-between gap-4">
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ FLOW_TEXT.depth }}</div>
                <div class="text-xs font-medium tabular-nums text-[#EC4141]">{{ theme.flowDepth }}</div>
              </div>
              <RangeSlider
                :model-value="theme.flowDepth"
                :min="0"
                :max="100"
                :step="1"
                variant="brand"
                @update:model-value="setFlowDepth"
              />
              <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500 dark:text-white/50">
                <span>{{ FLOW_TEXT.airy }}</span>
                <span>{{ FLOW_TEXT.deep }}</span>
              </div>
            </label>
            <label class="block">
              <div class="mb-1.5 flex items-center justify-between gap-4">
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ FLOW_TEXT.speed }}</div>
                <div class="text-xs font-medium tabular-nums text-[#EC4141]">{{ theme.flowSpeed }}</div>
              </div>
              <RangeSlider
                :model-value="theme.flowSpeed"
                :min="0"
                :max="100"
                :step="1"
                variant="brand"
                @update:model-value="setFlowSpeed"
              />
              <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500 dark:text-white/50">
                <span>{{ FLOW_TEXT.calm }}</span>
                <span>{{ FLOW_TEXT.brisk }}</span>
              </div>
            </label>
            <label class="block">
              <div class="mb-1.5 flex items-center justify-between gap-4">
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ FLOW_TEXT.texture }}</div>
                <div class="text-xs font-medium tabular-nums text-[#EC4141]">{{ theme.flowTexture }}</div>
              </div>
              <RangeSlider
                :model-value="theme.flowTexture"
                :min="0"
                :max="100"
                :step="1"
                variant="brand"
                @update:model-value="setFlowTexture"
              />
              <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500 dark:text-white/50">
                <span>{{ FLOW_TEXT.clean }}</span>
                <span>{{ FLOW_TEXT.textured }}</span>
              </div>
            </label>
          </div>
        </div>

        <div v-if="materialMode === 'blur'" class="px-4 py-3">
          <div class="mb-3 flex items-center justify-between gap-3">
            <div class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ BLUR_TEXT.panelTitle }}</div>
            <div class="rounded-full bg-[#EC4141]/10 px-2.5 py-1 text-[11px] font-medium text-[#EC4141]">
              {{ theme.windowBlurTint }}
            </div>
          </div>
          <label class="block">
            <RangeSlider
              :model-value="theme.windowBlurTint"
              :min="0"
              :max="100"
              :step="1"
              variant="brand"
              @update:model-value="setWindowBlurTint"
            />
            <div class="mt-1 flex items-center justify-between text-[11px] text-gray-500 dark:text-white/50">
              <span>{{ BLUR_TEXT.clear }}</span>
              <span>{{ BLUR_TEXT.solid }}</span>
            </div>
          </label>
        </div>

        <button
          type="button"
          class="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-white/30 dark:hover:bg-white/10"
          @click="squareOpen = true"
        >
          <span class="min-w-0">
            <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.squareEntry }}</span>
            <span class="mt-0.5 block truncate text-xs text-gray-500 dark:text-gray-400">{{ isEnglish ? 'Import theme packages, apply icons, stickers & component colors' : '导入主题包并应用图标、贴纸与组件色块' }}</span>
          </span>
          <ChevronRight class="h-4 w-4 shrink-0 text-gray-400 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="group flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-white/30 dark:hover:bg-white/10"
          @click="openCustomSkin()"
        >
          <span class="min-w-0">
            <span class="block text-sm font-medium text-gray-800 dark:text-gray-200">{{ isEnglish ? 'Wallpaper Center' : '壁纸中心' }}</span>
            <span class="mt-0.5 block truncate text-xs text-gray-500 dark:text-gray-400">{{ isEnglish ? 'Custom backgrounds & dynamic wallpapers' : '自定义背景与动态壁纸' }}</span>
          </span>
          <ChevronRight class="h-4 w-4 shrink-0 text-gray-400 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        </button>

        <div class="flex items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/30 dark:hover:bg-white/10">
          <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.switchStyleTitle }}</span>
          <button
            type="button"
            :ref="(el) => registerStyleTrigger('switchStyle', el)"
            class="flex h-9 w-44 shrink-0 items-center justify-between rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-800 outline-none transition hover:bg-white/75 focus:border-[#EC4141]/50 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-100 dark:hover:bg-white/15"
            @click="toggleStyleDropdown('switchStyle')"
          >
            <span class="truncate">{{ currentSwitchStyleLabel }}</span>
            <ChevronDown
              class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
              :class="styleDropdownId === 'switchStyle' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

      <Teleport to="body">
        <Transition name="settings-dropdown">
          <div
            v-if="schemeDropdownId"
            ref="schemePanelRef"
            class="settings-inline-dropdown custom-scrollbar"
            :style="schemePanelStyle"
          >
            <button
              v-for="option in SCHEME_OPTIONS"
              :key="option.value"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': colorScheme === option.value }"
              @click="selectColorScheme(option.value)"
            >
              <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
              <Check
                v-if="colorScheme === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </div>
        </Transition>

        <Transition name="settings-dropdown">
          <div
            v-if="styleDropdownId"
            ref="stylePanelRef"
            class="settings-inline-dropdown custom-scrollbar"
            :style="stylePanelStyle"
          >
            <button
              v-for="option in SWITCH_STYLE_OPTIONS"
              :key="String(option.value)"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': useGlassSwitch === option.value }"
              @click="selectSwitchStyle(option.value)"
            >
              <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
              <Check
                v-if="useGlassSwitch === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </div>
        </Transition>
        <Transition name="settings-dropdown">
          <div
            v-if="materialDropdownId"
            ref="materialPanelRef"
            class="settings-inline-dropdown custom-scrollbar"
            :style="materialPanelStyle"
          >
            <button
              v-for="option in MATERIAL_OPTIONS"
              :key="option.value"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': currentMaterialPreset === option.value }"
              :disabled="isMaterialPresetDisabled(option.value)"
              :title="materialPresetHint(option.value)"
              @click="selectMaterialPreset(option.value)"
            >
              <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
              <Check
                v-if="currentMaterialPreset === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </div>
        </Transition>
      </Teleport>
      </div>
    </section>


    <!-- 主题色选色弹窗：入口已并入「主题」分组 -->
    <ThemeAccentColorModal
      :open="isAccentModalOpen"
      :text="TEXT"
      :presets="ACCENT_COLOR_PRESETS"
      @update:open="isAccentModalOpen = $event"
    />

    <ThemePlayerDetailSection :text="TEXT" />

    <section class="space-y-3">
      <h2 class="flex items-center justify-between gap-4 text-sm font-bold text-gray-800 dark:text-gray-200">
        <span class="flex items-center gap-2">
          <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
          {{ TEXT.trayMenuTitle }}
        </span>
        <SettingHint :text="TEXT.customTrayMenuHint" />
      </h2>

      <div class="flex items-center justify-between gap-4 rounded-2xl border border-gray-200/40 bg-white/20 px-4 py-3 transition-all hover:border-[#EC4141]/35 hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:hover:bg-white/10">
        <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.customTrayMenu }}</span>
        <button
          type="button"
          :ref="(el) => registerTrayTrigger('trayStyle', el)"
          class="flex h-9 w-44 shrink-0 items-center justify-between rounded-lg border border-black/10 bg-white/55 px-3 text-xs font-medium text-gray-800 outline-none transition hover:bg-white/75 focus:border-[#EC4141]/50 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/10 dark:text-gray-100 dark:hover:bg-white/15"
          @click="toggleTrayDropdown('trayStyle')"
        >
          <span class="truncate">{{ currentTrayStyleLabel }}</span>
          <ChevronDown
            class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
            :class="trayDropdownId === 'trayStyle' ? 'rotate-180' : ''"
            aria-hidden="true"
          />
        </button>
      </div>

      <Teleport to="body">
        <Transition name="settings-dropdown">
          <div
            v-if="trayDropdownId"
            ref="trayPanelRef"
            class="settings-inline-dropdown custom-scrollbar"
            :style="trayPanelStyle"
          >
            <button
              v-for="option in TRAY_STYLE_OPTIONS"
              :key="String(option.value)"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': useCustomTrayMenu === option.value }"
              @click="selectTrayStyle(option.value)"
            >
              <span class="min-w-0 flex-1 truncate">{{ option.label }}</span>
              <Check
                v-if="useCustomTrayMenu === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </div>
        </Transition>
      </Teleport>
    </section>

    <section class="space-y-3"> 
      <h2 class="flex items-center justify-between gap-4 text-sm font-bold text-gray-800 dark:text-gray-200">
        <span class="flex items-center gap-2">
          <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
          {{ TEXT.leaderboardTitle }}
        </span>
        <SettingHint :text="TEXT.leaderboardHint" />
      </h2>

      <div class="flex items-center justify-between gap-4 rounded-2xl border border-gray-200/40 bg-white/20 px-4 py-3 transition-all hover:border-[#EC4141]/35 hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:hover:bg-white/10">
        <span class="min-w-0 text-sm font-medium text-gray-800 dark:text-gray-200">{{ TEXT.leaderboardEnable }}</span>
        <button
          type="button"
          class="glass-switch"
          :class="{ 'is-checked': showLeaderboard }"
          @click="setShowLeaderboard(!showLeaderboard)"
        ></button>
      </div>
    </section>

    <SettingsSidebar />

    <SettingsTopBarLayout />

    <SettingsFooterLayout />

    <ThemeGallery v-if="squareOpen" @close="squareOpen = false" />
  </div>
</template>

<style scoped> /* 样式 */
.flow-panel-enter-active, /* 样式 */
.flow-panel-leave-active { /* 样式 */
  transition: opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1),
              transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
  transform-origin: top center;
}

.flow-panel-enter-from, /* 样式 */
.flow-panel-leave-to { /* 样式 */
  opacity: 0;
  transform: scale(0.96) translateY(-10px);
}

</style>
