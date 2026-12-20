import type { PluginSearchResult } from '../../types';
import type { PluginRawItem } from '../../types/pluginRawData';

// 原始条目/沙箱元数据类型已下沉到 types 层，此处保留原导出路径兼容旧引用。
export type { PluginRawItem, PluginSandboxMetadata } from '../../types/pluginRawData';

/** 将未知值收窄为普通键值对象（数组/null/原始值返回 null） */
export function asRawRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 插件调用失败日志：优先取 error.message，退化到字符串化（区别于对用户展示的 errorText） */
export function pluginErrorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

interface LastPluginErrorHost {
  __lastPluginError?: string;
}

/** 记录最近一次插件错误（跨模块共享诊断状态） */
export function setLastPluginError(message: string): void {
  (globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError = message;
}

/** 读取最近一次插件错误（已 trim） */
export function getLastPluginErrorText(): string {
  return String((globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError || '').trim();
}

function pluginText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function pluginNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return fallback;
}

/** 将未知对象收窄为插件原始条目（仅接受普通对象，数组/原始值返回 undefined）。 */
export function toPluginRawItem(value: unknown): PluginRawItem | undefined {
  const record = asRawRecord(value);
  return record ? (record as PluginRawItem) : undefined;
}

/** 将未知值规整为统一的插件搜索结果对象，用于跨插件边界的运行时校验。 */
export function asPluginSearchResult(
  value: unknown,
  fallback: Partial<PluginSearchResult> = {},
): PluginSearchResult {
  const record = asRawRecord(value) ?? {};
  const name = record.name !== undefined
    ? pluginText(record.name, fallback.name ?? '')
    : fallback.name;
  return {
    ...record,
    id: pluginText(record.id, fallback.id ?? ''),
    title: pluginText(record.title ?? record.name, fallback.title ?? fallback.name ?? ''),
    name,
    artist: pluginText(record.artist ?? record.singer, fallback.artist ?? ''),
    album: pluginText(record.album ?? record.albumName, fallback.album ?? ''),
    coverUrl: pluginText(record.coverUrl ?? record.img, fallback.coverUrl ?? ''),
    duration: pluginNumber(record.duration, fallback.duration ?? 0),
    platform: pluginText(record.platform, fallback.platform ?? ''),
    platformId: pluginText(record.platformId ?? record.id, fallback.platformId ?? ''),
    pluginId: pluginText(record.pluginId, fallback.pluginId ?? ''),
    rawData: toPluginRawItem(record.rawData) ?? fallback.rawData,
  };
}

/** 将插件返回的条目列表规整为 PluginSearchResult[]。 */
export function asPluginSearchResultList(value: unknown): PluginSearchResult[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asPluginSearchResult(item));
}
