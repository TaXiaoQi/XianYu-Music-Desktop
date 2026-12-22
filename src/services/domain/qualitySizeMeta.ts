import { normalizeQualityKey } from './qualityLadder';
import type { QualityKey, Song } from '../../types';

import { downloadApi } from '../tauri/downloadApi';
import { errorMessageText } from '../../utils/errorMessage';

function parseQualitySizeText(size: unknown): number | null {
  if (typeof size === 'number') return size > 0 ? Math.floor(size) : null;
  if (typeof size !== 'string') return null;
  const s = size.trim().toLowerCase();
  if (!s || s === '0' || s === '未知' || s === 'unknown' || s === '--' || s === '-') return null;
  const m = /^([\d.]+)\s*([kmgt]?b?)$/.exec(s);
  if (!m) return null;
  const v = Number.parseFloat(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  const unit = m[2];
  const mult = unit === 'k' || unit === 'kb'
    ? 1024
    : unit === 'm' || unit === 'mb'
      ? 1024 * 1024
      : unit === 'g' || unit === 'gb'
        ? 1024 * 1024 * 1024
        : unit === 't' || unit === 'tb'
          ? 1024 * 1024 * 1024 * 1024
          : 1;
  return Math.round(v * mult);
}

function readQualitySizeFromMeta(song: Song, quality: QualityKey): number | null {
  const scan = (raw: unknown): number | null => {
    if (!raw || typeof raw !== 'object') return null;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (normalizeQualityKey(k) !== quality) continue;
      const size = (v && typeof v === 'object')
        ? (v as Record<string, unknown>).size
        : undefined;
      const bytes = parseQualitySizeText(size);
      if (bytes != null) return bytes;
    }
    return null;
  };
  const songRecord = song as Song & { qualities?: unknown; _types?: unknown };
  const rawData = song.rawData;
  const rawRecord = rawData && typeof rawData === 'object' ? rawData as Record<string, unknown> : null;
  if (rawRecord) {
    const r = scan(rawRecord.qualities);
    if (r != null) return r;
  }
  const direct = scan(songRecord.qualities);
  if (direct != null) return direct;
  const lx = scan(songRecord._types);
  if (lx != null) return lx;
  if (rawRecord) {
    return scan(rawRecord._types);
  }
  return null;
}

export async function probeSizesForKeys(
  song: Song,
  keys: QualityKey[],
  urlFor: (q: QualityKey) => string | undefined,
  onSize: (q: QualityKey, bytes: number) => void,
  opts?: { metaOnly?: boolean },
): Promise<Set<QualityKey>> {
  const sized = new Set<QualityKey>();
  await Promise.all(keys.map(async (q) => {
    const url = opts?.metaOnly ? undefined : urlFor(q);
    if (url) {
      try {
        const info = await downloadApi.probeUrlSize(url);
        if (typeof info?.size === 'number' && info.size > 0) {
          onSize(q, info.size);
          sized.add(q);
          return;
        }
      } catch (e: unknown) {
        console.warn(`[QualitySize] ${q} 体积探测失败:`, errorMessageText(e));
      }
    }
    const meta = readQualitySizeFromMeta(song, q);
    if (meta != null) {
      onSize(q, meta);
      sized.add(q);
    }
  }));
  return sized;
}
