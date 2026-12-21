import type {
  DesktopThemeSurface,
  DesktopThemeVisuals,
  PerPageBackground,
  ThemeSettings,
} from '../../types';
import { normalizeThemeColor } from '../../utils/themeColor';
import {
  chooseBoolean,
  pickOption,
  type OptionalFields,
} from './settingsPrimitives';

export type DesktopThemeVisualsPatch = Partial<Pick<DesktopThemeVisuals, 'quickEntryShape'>> & {
  icons?: Record<string, string>;
  stickers?: Record<string, string>;
  surfaces?: Record<string, Partial<DesktopThemeSurface>>;
};

export type ThemeSettingsPatch = OptionalFields<Omit<ThemeSettings, 'customBackground' | 'desktopTheme' | 'perPageBackgrounds'>> & {
  customBackground?: OptionalFields<ThemeSettings['customBackground']>;
  desktopTheme?: DesktopThemeVisualsPatch;
  /** 主题包每页壁纸：整体替换语义（应用/换包时随包写入，重置时清空），不走逐字段合并 */
  perPageBackgrounds?: Record<string, PerPageBackground>;
};

const FOREGROUND_STYLE_BY_VALUE: Record<string, ThemeSettings['customBackground']['foregroundStyle']> = {
  dark: 'dark',
};

export function normalizeForegroundStyle(
  foregroundStyle: string | null | undefined,
): ThemeSettings['customBackground']['foregroundStyle'] {
  return FOREGROUND_STYLE_BY_VALUE[foregroundStyle ?? ''] ?? 'light';
}

const COVER_BEHAVIOR_OPTIONS: readonly ThemeSettings['playerDetailCoverBehavior'][] = ['remember', 'hide', 'show'];
const DETAIL_STYLE_OPTIONS: readonly ThemeSettings['playerDetailStyle'][] = ['vinyl', 'classic', 'amll'];
const VINYL_MATERIAL_OPTIONS: readonly ThemeSettings['playerDetailVinylMaterial'][] = ['marble', 'oak', 'matte', 'light'];
const VINYL_PLATTER_STYLE_OPTIONS: readonly ThemeSettings['playerDetailVinylPlatterStyle'][] = ['metal', 'vinyl'];

const legacyCoverFlagToMode = (flag: unknown): 'show' | 'hide' | undefined => {
  if (typeof flag !== 'boolean') {
    return undefined;
  }
  return flag ? 'show' : 'hide';
};

const isThemeAssetReference = (value: unknown): value is string => (
  typeof value === 'string'
  && value.length <= 512
  && !value.includes('\\')
  && (value.startsWith('http://') || value.startsWith('https://') || value.startsWith('/') || value.startsWith('data:image/'))
);

/** 每页壁纸 pageId 形态：字母开头，允许数字/下划线/中划线（对齐主题包契约） */
const PER_PAGE_BG_KEY_RE = /^[a-z][a-z0-9_-]{0,30}$/i;

const clampRatio = (candidate: unknown, fallback: number): number => {
  const num = Number(candidate);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : fallback;
};

/** 每页壁纸归一化：入口为包解析与持久化回读，非法页/非法值直接丢弃或回落默认 */
const normalizePerPageBackgrounds = (
  candidate: Record<string, PerPageBackground> | undefined,
): Record<string, PerPageBackground> => {
  const output: Record<string, PerPageBackground> = {};
  if (!candidate) return output;
  for (const [key, value] of Object.entries(candidate)) {
    if (!PER_PAGE_BG_KEY_RE.test(key) || !value || typeof value !== 'object') continue;
    const imagePath = typeof value.imagePath === 'string' ? value.imagePath : '';
    if (!imagePath || imagePath.length > 1024) continue;
    const blur = Number(value.blur);
    const scale = Number(value.scale);
    const translateX = Number(value.translateX);
    const translateY = Number(value.translateY);
    output[key] = {
      imagePath,
      blur: Number.isFinite(blur) ? Math.max(0, Math.min(100, Math.round(blur))) : 20,
      opacity: clampRatio(value.opacity, 1),
      maskColor: /^#[0-9a-f]{6}$/i.test(String(value.maskColor ?? '')) ? String(value.maskColor).toUpperCase() : '#000000',
      maskAlpha: clampRatio(value.maskAlpha, 0.4),
      scale: Number.isFinite(scale) && scale > 0 ? Math.max(0.8, Math.min(2.4, scale)) : 1,
      translateX: Number.isFinite(translateX) ? Math.max(-1, Math.min(1, translateX)) : 0,
      translateY: Number.isFinite(translateY) ? Math.max(-1, Math.min(1, translateY)) : 0,
      foregroundStyle: value.foregroundStyle === 'dark' ? 'dark' : 'light',
    };
  }
  return output;
};

const mergeDesktopTheme = (
  base: DesktopThemeVisuals,
  patch: ThemeSettingsPatch['desktopTheme'] | undefined,
): DesktopThemeVisuals => {
  const mergeAssets = (current: Record<string, string>, incoming: Record<string, string> | undefined) => {
    const next = { ...current };
    if (!incoming) return next;
    for (const [key, value] of Object.entries(incoming)) {
      if (/^[a-z][a-z0-9_.-]{0,80}$/i.test(key) && isThemeAssetReference(value)) next[key] = value;
    }
    return next;
  };
  const surfaces = { ...base.surfaces };
  for (const [key, value] of Object.entries(patch?.surfaces ?? {})) {
    if (!/^[a-z][a-z0-9_.-]{0,80}$/i.test(key)) continue;
    if (!value || typeof value.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.color)) continue;
    const opacity = Number(value.opacity);
    if (Number.isFinite(opacity)) surfaces[key] = { color: value.color.toUpperCase(), opacity: Math.max(0, Math.min(1, opacity)) };
  }

  return {
    quickEntryShape: pickOption(patch?.quickEntryShape, base.quickEntryShape, ['circle', 'rounded', 'square'] as const),
    icons: mergeAssets(base.icons, patch?.icons),
    stickers: mergeAssets(base.stickers, patch?.stickers),
    surfaces,
  };
};

export const mergeThemeSettings = (base: ThemeSettings, patch: ThemeSettingsPatch): ThemeSettings => {
  const { showPlayerDetailCoverByDefault: legacyCoverVisible, ...usablePatch } = patch as ThemeSettingsPatch & {
    showPlayerDetailCoverByDefault?: unknown;
  };
  const mergedBackground = { ...base.customBackground, ...(patch.customBackground ?? {}) };
  const coverBehavior = pickOption(
    patch.playerDetailCoverBehavior,
    legacyCoverFlagToMode(legacyCoverVisible) ?? base.playerDetailCoverBehavior,
    COVER_BEHAVIOR_OPTIONS,
  );

  return {
    ...base,
    ...usablePatch,
    desktopTheme: mergeDesktopTheme(base.desktopTheme, usablePatch.desktopTheme),
    accentColor: normalizeThemeColor(usablePatch.accentColor, base.accentColor),
    playerDetailCoverBehavior: coverBehavior,
    playerDetailStyle: pickOption(patch.playerDetailStyle, base.playerDetailStyle, DETAIL_STYLE_OPTIONS),
    playerDetailMeshBackground: chooseBoolean(patch.playerDetailMeshBackground, base.playerDetailMeshBackground),
    playerDetailMeshAntiAlias: chooseBoolean(patch.playerDetailMeshAntiAlias, base.playerDetailMeshAntiAlias),
    playerDetailVinylMaterial: pickOption(patch.playerDetailVinylMaterial, base.playerDetailVinylMaterial, VINYL_MATERIAL_OPTIONS),
    playerDetailVinylPlatterStyle: pickOption(patch.playerDetailVinylPlatterStyle, base.playerDetailVinylPlatterStyle, VINYL_PLATTER_STYLE_OPTIONS),
    lastPlayerDetailCoverVisible: chooseBoolean(patch.lastPlayerDetailCoverVisible, base.lastPlayerDetailCoverVisible),
    perPageBackgrounds: patch.perPageBackgrounds !== undefined
      ? normalizePerPageBackgrounds(patch.perPageBackgrounds)
      : base.perPageBackgrounds,
    customBackground: {
      ...mergedBackground,
      foregroundStyle: normalizeForegroundStyle(mergedBackground.foregroundStyle),
    },
  };
};
