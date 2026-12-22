import type { MvQualityKey } from '../../types';
import { MV_QUALITY_KEYS } from '../../types';

/**
 * 设置域合并的核心约定：patch 中值为 undefined 视为「不覆盖」，其余值需通过
 * 各自的合法性校验后才会写入结果。以下辅助原语统一表达这些语义。
 */
export type OptionalFields<T> = { [K in keyof T]?: T[K] };

export const withFallback = <V>(candidate: V | null | undefined, fallback: V): V => candidate ?? fallback;

export const definedOr = <V>(candidate: V | undefined, fallback: V): V =>
  (candidate !== undefined ? candidate : fallback);

export const chooseBoolean = (candidate: unknown, fallback: boolean): boolean =>
  (typeof candidate === 'boolean' ? candidate : fallback);

export const pickString = (candidate: unknown, fallback: string): string =>
  (typeof candidate === 'string' ? candidate : fallback);

export const pickOption = <T extends string>(candidate: unknown, fallback: T, allowed: readonly T[]): T =>
  (allowed.includes(candidate as T) ? (candidate as T) : fallback);

export const roundPositive = (candidate: number | undefined, fallback: number): number => {
  if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) {
    return fallback;
  }
  return Math.round(candidate);
};

export const clampFadeDuration = (candidate: number | undefined, fallback: number): number => {
  if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) {
    return fallback;
  }
  return Math.min(2000, Math.max(100, Math.round(candidate)));
};

export const clampCrossfadeSeconds = (candidate: number | undefined, fallback: number): number => {
  if (candidate === undefined || !Number.isFinite(candidate)) {
    return fallback;
  }
  return Math.min(12, Math.max(1, Math.round(candidate)));
};

export const resolveMvQuality = (
  candidate: MvQualityKey | undefined,
  fallback: MvQualityKey | undefined,
): MvQualityKey => (MV_QUALITY_KEYS.includes(candidate as MvQualityKey) ? (candidate as MvQualityKey) : fallback ?? '720P');
