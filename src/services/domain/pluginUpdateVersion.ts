// 版本号比较单点：Core 优先（XianYu-Music-Core version.compare_versions，
// commit e889f9e 下沉，语义以本文件原 TS 实现为基准——任意段数、[._+]
// 分隔、数字/字母边界拆分、数值>字符串），经 Tauri command
// compare_versions_core 调用；宿主不可用/调用失败回退下方本地实现。
// 本地实现保留，不得删除（fallback 路径）。
import { compareVersionsViaCore, extractMusicFreeVersionViaCore, extractMusicFreeSrcUrlViaCore } from '../tauri/coreMusicApi';

function parseVersionParts(v: string): Array<number | string> {
  const s = String(v)
    .trim()
    .replace(/^[vV]\s*/, '')
    .replace(/(\d)([a-zA-Z])/g, '$1.$2')
    .replace(/([a-zA-Z])(\d)/g, '$1.$2');
  const parts = s.split(/[.\-_+]+/).filter(p => p.length > 0);
  return parts.map(p => (/^\d+$/.test(p) ? parseInt(p, 10) : p.toLowerCase()));
}

function compareVersionToken(a: number | string, b: number | string): number {
  const aNum = typeof a === 'number';
  const bNum = typeof b === 'number';
  if (aNum && bNum) return a - b;
  if (aNum) return 1;
  if (bNum) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareVersions(a: string, b: string): number {
  const va = parseVersionParts(a);
  const vb = parseVersionParts(b);
  const maxLen = Math.max(va.length, vb.length);
  for (let i = 0; i < maxLen; i++) {
    const ta = i < va.length ? va[i] : 0;
    const tb = i < vb.length ? vb[i] : 0;
    const diff = compareVersionToken(ta, tb);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Core 优先版本比较：先调 Core compare_versions_core（version 单点），
 * Core 不可用（null）/ 调用失败时回退本地 compareVersions。
 * 供异步调用链（插件更新检查、订阅安装）使用。
 */
export async function compareVersionsCoreFirst(a: string, b: string): Promise<number> {
  const core = await compareVersionsViaCore(a, b);
  return core ?? compareVersions(a, b);
}

export function extractMusicFreeVersion(script: string): string | null {
  const propMatches = [...script.matchAll(/[{,]\s*version\s*:\s*['"]([^'"]+)['"]/g)];
  if (propMatches.length > 0) {
    return propMatches[propMatches.length - 1][1];
  }

  const match = script.match(/version\s*[=:]\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

export function extractMusicFreeSrcUrl(script: string): string | null {
  const propMatches = [...script.matchAll(/[{,]\s*srcUrl\s*:\s*['"]([^'"]+)['"]/g)];
  if (propMatches.length > 0) {
    return propMatches[propMatches.length - 1][1];
  }

  const match = script.match(/srcUrl\s*[=:]\s*['"]([^'"]+)['"]/);
  return match ? match[1] : null;
}

// ==================== Core 优先版本（mf_script 单点） ====================
//
// 本地版本/源地址提取的 fallback 改调 Core mf_script
// （extract_musicfree_version / extract_musicfree_src_url 命令）。Core 实现是
// Server 正则的超集（兼容反引号模板串、值 trim、值内换行不误取），TS 窄版
// 正则保留为 Core 不可用/调用失败时的 fallback。调用方为异步链路。

export async function extractMusicFreeVersionCoreFirst(script: string): Promise<string | null> {
  try {
    const core = await extractMusicFreeVersionViaCore(script);
    if (core != null) return core;
  } catch { /* Core 不可用 → 回退 TS */ }
  return extractMusicFreeVersion(script);
}

export async function extractMusicFreeSrcUrlCoreFirst(script: string): Promise<string | null> {
  try {
    const core = await extractMusicFreeSrcUrlViaCore(script);
    if (core != null) return core;
  } catch { /* Core 不可用 → 回退 TS */ }
  return extractMusicFreeSrcUrl(script);
}