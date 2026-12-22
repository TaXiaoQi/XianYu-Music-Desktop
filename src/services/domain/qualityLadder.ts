// Quality ladder classification (Core-first + TS fallback).
// Moved out of types/index.ts so the types layer stays pure data/type declarations
// and never runtime-imports services/tauri.
import type { QualityKey } from '../../types';
import {
  ALL_QUALITY_KEYS,
  BAKA_PLUGIN_QUALITY_KEYS,
  QUALITY_META,
} from '../../types';
import {
  warmCoreQualityCaches,
  warmCoreMfQualityCache,
  readCoreNormalizedQuality,
  readCoreBakaLegacyQuality,
  readCoreMfQuality,
} from '../tauri/coreMusicApi';

export const BAKA_TO_LEGACY_QUALITY_MAP: Record<QualityKey, 'low' | 'standard' | 'high' | 'super'> = {
  mgg: 'low',
  '128k': 'low',
  '192k': 'standard',
  '320k': 'high',
  flac: 'super',
  flac24bit: 'super',
  hires: 'super',
  vinyl: 'super',
  dolby: 'super',
  dts: 'super',
  atmos: 'super',
  spatial: 'super',
  atmos_plus: 'super',
  atmos_pro: 'super',
  master: 'super',
};

const QUALITY_KEY_ALIASES: Record<string, QualityKey> = {
  '96k': 'mgg',
  ogg96: 'mgg',
  mgg: 'mgg',
  '128': '128k',
  '128k': '128k',
  '192': '192k',
  '192k': '192k',
  ogg192: '192k',
  '320': '320k',
  '320k': '320k',
  ogg320: '320k',
  exhigh: '320k',
  flac: 'flac',
  sq: 'flac',
  super: 'flac',
  lossless: 'flac',
  flac24: 'flac24bit',
  '24bit': 'flac24bit',
  '24bits': 'flac24bit',
  '24_bit': 'flac24bit',
  flac24bit: 'flac24bit',
  hires: 'hires',
  'hi-res': 'hires',
  hi_res: 'hires',
  hr: 'hires',
  vinyl: 'vinyl',
  dolby: 'dolby',
  dts: 'dts',
  atmos: 'atmos',
  galaxy: 'atmos',
  atmosplus: 'atmos_plus',
  atmos_plus: 'atmos_plus',
  'atmos+': 'atmos_plus',
  galaxy51: 'atmos_plus',
  atmospro: 'atmos_pro',
  atmos_pro: 'atmos_pro',
  galaxy916: 'atmos_pro',
  master: 'master',
};

// Core 预热探针键空间：梯子全键 + 插件键（96k）+ 全部别名键（有限集合）。

const CORE_NORMALIZE_PROBE_KEYS: string[] = [...new Set([
  ...ALL_QUALITY_KEYS,
  ...BAKA_PLUGIN_QUALITY_KEYS,
  ...Object.keys(QUALITY_KEY_ALIASES),
])];
const CORE_BAKA_LEGACY_PROBE_KEYS: string[] = [...ALL_QUALITY_KEYS];

let coreQualityWarmStarted = false;

/**
 * 启动时预热 Core 音质判定缓存（fire-and-forget；失败静默回退 TS 表）。
 * 由 main.ts 在应用启动时调用；测试/非 Tauri 环境下 invoke 失败即整表降级，
 * 判定函数始终可用。不在判定函数内部懒触发，避免纯函数产生隐式 IPC。
 */
export function startCoreQualityWarm(): void {
  if (coreQualityWarmStarted) return;
  coreQualityWarmStarted = true;
  warmCoreQualityCaches(CORE_NORMALIZE_PROBE_KEYS, CORE_BAKA_LEGACY_PROBE_KEYS).catch(() => {});
  // MF 四级入参键映射（quality_key_to_mf_quality）：已知档位键 + 未知键探针，
  // 消除 TS 未知键 rank 0 → low 与 Core standard 的语义分叉（Core 为准）。
  warmCoreMfQualityCache([...new Set([...ALL_QUALITY_KEYS, 'unknown'])]).catch(() => {});
}

export function normalizeQualityKey(raw: unknown): QualityKey | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '').replace(/-/g, '_');
  if (!normalized) return null;
  const tsResult = normalized in QUALITY_META
    ? normalized as QualityKey
    : QUALITY_KEY_ALIASES[normalized] ?? null;
  // Core 命中优先；未就绪/未识别（含 Core 梯子暂缺的 spatial）回退 TS 表。
  const core = readCoreNormalizedQuality(normalized);
  return (core ?? tsResult) as QualityKey | null;
}

/**
 * MF 四级入参键映射（rank 阈值）。Core music/quality 同构实现
 * quality_key_to_mf_quality 已暴露 command：Core 预热缓存命中优先；
 * 未就绪（低版本宿主/调用失败）回退下方 TS rank 映射。
 * 未知键语义分叉已消除：Core 对未知键返回 standard（预热探针含 'unknown'），
 * Core 就绪时未知键与本函数无 TS rank 0 → low 的旧分叉。
 */
export function qualityKeyToBakaLegacyQuality(q: QualityKey): 'low' | 'standard' | 'high' | 'super' {
  const core = readCoreBakaLegacyQuality(q);
  return (core ?? BAKA_TO_LEGACY_QUALITY_MAP[q]) as 'low' | 'standard' | 'high' | 'super';
}

export function qualityKeyToMfQuality(q: QualityKey): 'low' | 'standard' | 'high' | 'super' {
  const core = readCoreMfQuality(q);
  if (core === 'low' || core === 'standard' || core === 'high' || core === 'super') return core;
  const rank = QUALITY_META[q]?.rank ?? 0;
  if (rank >= 6) return 'super';
  if (rank >= 5) return 'high';
  if (rank >= 4) return 'standard';
  return 'low';
}
