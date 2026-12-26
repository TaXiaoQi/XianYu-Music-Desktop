
import { lyricsApi } from '../tauri/lyricsApi';
import { convertKugouKrcViaCore, convertLxLyricViaCore, isKugouKrcLikeViaCore } from '../tauri/coreMusicApi';
import {
  buildEnhancedBody,
  convertLxLyricToEnhancedLrc,
  msToTimestamp,
  type WordTimeEntry,
} from './lxLyricsBuilder';

const convertPluginLxLyricToEnhancedLrc = (text: string): string => convertLxLyricToEnhancedLrc(text, 'plugin');

function buildKrcWordTimes(
  markers: RegExpMatchArray[],
  lineStartMs: number,
  mode: 'absolute' | 'relative',
): WordTimeEntry[] {
  const entries: WordTimeEntry[] = [];
  let previousStart = -Infinity;

  for (const marker of markers) {
    const offset = Number(marker[1]);
    const duration = Number(marker[2]);
    if (!Number.isFinite(offset) || !Number.isFinite(duration)) continue;

    const base = mode === 'absolute' ? offset : lineStartMs + offset;
    const startMs = Math.max(previousStart, base);
    const endMs = Math.max(startMs, base + Math.max(0, duration));
    previousStart = startMs;

    entries.push({
      index: marker.index ?? 0,
      endIndex: (marker.index ?? 0) + marker[0].length,
      startMs,
      endMs,
    });
  }

  return entries;
}

function scoreKrcMode(
  mode: 'absolute' | 'relative',
  markers: RegExpMatchArray[],
  times: WordTimeEntry[],
  lineStartMs: number,
  lineDurMs: number,
): number {
  let score = 0;
  let previousStart = -Infinity;
  let backward = 0;
  let beforeLineStart = 0;
  let beyondWindow = 0;

  for (const entry of times) {
    if (entry.startMs < previousStart) backward++;
    previousStart = entry.startMs;
    if (entry.startMs < lineStartMs) beforeLineStart++;
    if (entry.startMs > lineStartMs + lineDurMs) beyondWindow++;
  }

  score -= beforeLineStart * 1_000_000;
  score -= beyondWindow * 50_000;
  score -= backward * 10_000;

  const firstOffset = markers.length > 0 ? Number(markers[0][1]) : NaN;
  if (Number.isFinite(firstOffset)) {
    score -= mode === 'absolute'
      ? Math.abs(firstOffset - lineStartMs)
      : Math.abs(firstOffset);
  }

  return score;
}

function convertKugouKrcToEnhancedLrc(krc: string): string {
  const lines = krc.split(/\r?\n/);
  const result: string[] = [];
  let convertedCount = 0;
  const linePattern = /^\[(\d+),(\d+)](.*)$/;
  const wordTimePattern = /\((-?\d+),(-?\d+)(?:,-?\d+)?\)/g;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const lineMatch = linePattern.exec(line);
    if (!lineMatch) continue;

    const lineStartMs = Number(lineMatch[1]);
    const lineDurMs = Number(lineMatch[2]);
    const body = lineMatch[3] ?? '';
    if (!Number.isFinite(lineStartMs) || !Number.isFinite(lineDurMs) || !body) continue;

    wordTimePattern.lastIndex = 0;
    const wordTimes = [...body.matchAll(wordTimePattern)];
    if (wordTimes.length === 0) continue;

    const absoluteTimes = buildKrcWordTimes(wordTimes, lineStartMs, 'absolute');
    if (absoluteTimes.length === 0) continue;

    const relativeTimes = buildKrcWordTimes(wordTimes, lineStartMs, 'relative');
    const absoluteScore = scoreKrcMode('absolute', wordTimes, absoluteTimes, lineStartMs, lineDurMs);
    const relativeScore = scoreKrcMode('relative', wordTimes, relativeTimes, lineStartMs, lineDurMs);
    const chosen = absoluteScore >= relativeScore ? absoluteTimes : relativeTimes;

    const convertedBody = buildEnhancedBody(body, chosen);
    if (!convertedBody) continue;
    result.push(`[${msToTimestamp(lineStartMs)}]${convertedBody}`);
    convertedCount++;
  }

  return convertedCount > 0 ? result.join('\n') : '';
}

function isKugouKrcLike(content: string): boolean {
  return /^\[\d+,\d+].*\(-?\d+,-?\d+(?:,-?\d+)?\)/m.test(content);
}

export interface PluginLyricsPayload {
  ttml?: string | null;
  lyric?: string | null;
  tlyric?: string | null;
  rlyric?: string | null;
  lxlyric?: string | null;
  yrc?: string | null;
  qrc?: string | null;
  eslrc?: string | null;
}

/** 是否为未解密的加密歌词密文（对齐移动端 pluginLyricLooksEncrypted）：
 * Baka 系插件 crypt:1 时返回 QRC/e-lrc 的 3DES+zlib 包 hex 密文，不能当歌词
 * 展示。判据：剥空白后几乎全为十六进制字符且无 [mm:ss 时间戳——真实歌词
 * （LRC/QRC/YRC/lys）必然带时间戳。 */
export function pluginLyricLooksEncrypted(text: string): boolean {
  const t = text.replace(/\s+/g, '');
  if (t.length < 48) return false;
  const nonHex = t.replace(/[0-9A-Fa-f]/g, '').length;
  return nonHex <= t.length * 0.05 && !/\[\d{1,3}:\d{2}/.test(text);
}

/** 解密插件密文歌词（QQ QRC / 酷我 e-lrc，3DES+zlib 压缩包 hex）——调后端
 * decrypt_plugin_lyric（三端同一 Rust 实现，与原生歌词源内部解密同款）。
 * 失败/空结果返回 null。 */
export async function decryptPluginLyricText(text: string): Promise<string | null> {
  try {
    const out = await lyricsApi.decryptPluginLyric(text.replace(/\s+/g, ''));
    const s = (out || '').trim();
    return s.length > 0 ? s : null;
  } catch {
    return null;
  }
}

export function buildPluginLyricsRaw(payload: PluginLyricsPayload): string {
  const parts: string[] = [];

  const ttml = payload.ttml?.trim();
  const yrc = payload.yrc?.trim();
  const qrc = payload.qrc?.trim();
  const eslrc = payload.eslrc?.trim();
  const lxlyric = payload.lxlyric?.trim();
  const lyric = payload.lyric?.trim();

  let wordLevelContent = '';
  if (ttml) {
    wordLevelContent = ttml;
  } else if (yrc) {
    wordLevelContent = yrc;
  } else if (qrc) {
    wordLevelContent = qrc;
  } else if (eslrc) {
    wordLevelContent = eslrc;
  } else if (lxlyric) {
    wordLevelContent = convertPluginLxLyricToEnhancedLrc(lxlyric);
  } else if (lyric && isKugouKrcLike(lyric)) {
    wordLevelContent = convertKugouKrcToEnhancedLrc(lyric);
  } else if (lyric) {
    // 无逐字字段，保留纯 LRC 走普通行
  }

  if (wordLevelContent) {
    parts.push(wordLevelContent);
  } else if (lyric) {
    parts.push(lyric);
  }

  if (parts.length === 0) return '';

  const tlyric = payload.tlyric?.trim();
  const rlyric = payload.rlyric?.trim();
  if (tlyric) parts.push(tlyric);
  if (rlyric) parts.push(rlyric);

  return parts.join('\n');
}

// ==================== Core 优先版本（解析内核单点） ====================
//
// lxlyric 解析内核改调 Core music/lyric_line.convert_plugin_lx_lyric、
// krc 嗅探/转换改调 Core is_kugou_krc_like / convert_kugou_krc（经
// convert_lx_lyric / convert_kugou_krc / is_kugou_krc_like 三个命令）；
// Core 不可用/调用失败回退上方本地 TS 实现，行为不变。TTML/YRC/QRC/e-lrc
// 原样透传，无需 Core。

export async function buildPluginLyricsRawCoreFirst(payload: PluginLyricsPayload): Promise<string> {
  const parts: string[] = [];

  const ttml = payload.ttml?.trim();
  const yrc = payload.yrc?.trim();
  const qrc = payload.qrc?.trim();
  const eslrc = payload.eslrc?.trim();
  const lxlyric = payload.lxlyric?.trim();
  const lyric = payload.lyric?.trim();

  let wordLevelContent = '';
  if (ttml) {
    wordLevelContent = ttml;
  } else if (yrc) {
    wordLevelContent = yrc;
  } else if (qrc) {
    wordLevelContent = qrc;
  } else if (eslrc) {
    wordLevelContent = eslrc;
  } else if (lxlyric) {
    const core = await convertLxLyricViaCore(lxlyric, false).catch(() => null);
    wordLevelContent = core !== null && core !== undefined ? core : convertPluginLxLyricToEnhancedLrc(lxlyric);
  } else if (lyric) {
    const coreLike = await isKugouKrcLikeViaCore(lyric).catch(() => null);
    const krcLike = coreLike ?? isKugouKrcLike(lyric);
    if (krcLike) {
      const core = await convertKugouKrcViaCore(lyric).catch(() => null);
      wordLevelContent = core !== null && core !== undefined ? core : convertKugouKrcToEnhancedLrc(lyric);
    }
  }

  if (wordLevelContent) {
    parts.push(wordLevelContent);
  } else if (lyric) {
    parts.push(lyric);
  }

  if (parts.length === 0) return '';

  const tlyric = payload.tlyric?.trim();
  const rlyric = payload.rlyric?.trim();
  if (tlyric) parts.push(tlyric);
  if (rlyric) parts.push(rlyric);

  return parts.join('\n');
}
