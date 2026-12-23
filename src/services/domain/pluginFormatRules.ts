// 插件格式判定规则热更（服务端 plugin_format_rules 下发，统一外层
// {code,msg,data}，经既有签名调用栈 signedRequest 走 authed_request）。
//
// 设计：
// - rulesVersion 做本地缓存判断（localStorage 持久化），服务端 rulesVersion
//   变化时才刷新缓存内容；
// - 拉取失败 / 离线时回退内置硬编码规则（lxPluginEngineBase.ts 原实现
//   保留为默认，行为不变）；
// - 匹配规则以正则动态构造（new RegExp(pattern, flags)），非法 pattern 跳过。
import { signedRequest } from '../auth/authService';
import { isBakaV2ScriptViaCore } from '../tauri/corePluginApi';

export interface LxPatternRule {
  pattern: string;
  desc?: string;
  require?: boolean;
}

export interface SongLevelErrorRule {
  pattern: string;
  desc?: string;
}

export interface PluginFormatRulesData {
  rulesVersion: string;
  lxPatterns: LxPatternRule[];
  bakaV2Marker: string;
  songLevelErrorPatterns: SongLevelErrorRule[];
}

const CACHE_KEY = 'xianyu_plugin_format_rules_cache';

interface RulesCachePayload {
  rulesVersion: string;
  lxPatterns: LxPatternRule[];
  bakaV2Marker: string;
  songLevelErrorPatterns: SongLevelErrorRule[];
}

let remoteRules: PluginFormatRulesData | null = null;
let fetchInFlight: Promise<void> | null = null;

/** 已加载的缓存（供测试/诊断），未加载返回 null。 */
export function getLoadedPluginFormatRules(): PluginFormatRulesData | null {
  return remoteRules;
}

function readCache(): RulesCachePayload | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.rulesVersion !== 'string') return null;
    if (!Array.isArray(parsed.lxPatterns) || !Array.isArray(parsed.songLevelErrorPatterns)) return null;
    return parsed as RulesCachePayload;
  } catch {
    return null;
  }
}

function writeCache(data: PluginFormatRulesData): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      rulesVersion: data.rulesVersion,
      lxPatterns: data.lxPatterns,
      bakaV2Marker: data.bakaV2Marker,
      songLevelErrorPatterns: data.songLevelErrorPatterns,
    }));
  } catch { /* ignore */ }
}

/** 安全编译下发正则（i 标志），非法 pattern 返回 null（跳过该条）。 */
export function compileRulePattern(pattern: string): RegExp | null {
  if (typeof pattern !== 'string' || !pattern.trim()) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/**
 * 拉取/刷新下发规则（每会话最多一次并发；失败静默，回退内置规则）。
 * 命中本地缓存且 rulesVersion 未变化时直接采用缓存。
 */
export function ensurePluginFormatRules(): Promise<void> {
  if (remoteRules || fetchInFlight) return fetchInFlight ?? Promise.resolve();
  fetchInFlight = (async () => {
    // 先采用上次成功的缓存（rulesVersion 相同则本轮无需刷新）
    const cached = readCache();
    try {
      const data = await signedRequest<PluginFormatRulesData>('plugin_format_rules', {}, {
        timeoutMs: 15000,
      });
      const normalized: PluginFormatRulesData = {
        rulesVersion: typeof data?.rulesVersion === 'string' ? data.rulesVersion : '',
        lxPatterns: Array.isArray(data?.lxPatterns) ? data.lxPatterns : [],
        bakaV2Marker: typeof data?.bakaV2Marker === 'string' ? data.bakaV2Marker : '',
        songLevelErrorPatterns: Array.isArray(data?.songLevelErrorPatterns) ? data.songLevelErrorPatterns : [],
      };
      if (!normalized.rulesVersion || normalized.lxPatterns.length === 0) {
        throw new Error('下发规则形状无效');
      }
      remoteRules = normalized;
      writeCache(normalized);
      return;
    } catch {
      // 服务端失败/离线：回退本地缓存（内容与 rulesVersion 一起缓存，
      // 与服务端 rulesVersion 无需再比对——缓存即上次下发的规则内容）
      if (cached) remoteRules = cached as PluginFormatRulesData;
    }
  })();
  try {
    return fetchInFlight;
  } finally {
    fetchInFlight.then(() => { fetchInFlight = null; }).catch(() => { fetchInFlight = null; });
  }
}

/** 下发 lx 识别规则编译结果；未加载返回 null（回退内置硬编码）。 */
export function getRemoteLxPatterns(): RegExp[] | null {
  if (!remoteRules) return null;
  const compiled = remoteRules.lxPatterns
    .map(r => compileRulePattern(r?.pattern ?? ''))
    .filter((re): re is RegExp => !!re);
  return compiled.length > 0 ? compiled : null;
}

/** 下发歌曲级错误规则编译结果；未加载返回 null（回退内置硬编码）。 */
export function getRemoteSongLevelErrorPatterns(): RegExp[] | null {
  if (!remoteRules) return null;
  const compiled = remoteRules.songLevelErrorPatterns
    .map(r => compileRulePattern(r?.pattern ?? ''))
    .filter((re): re is RegExp => !!re);
  return compiled.length > 0 ? compiled : null;
}

/** 下发 baka v2 标记（首行脚本标记正则字符串）；未加载返回内置默认。 */
export function getBakaV2Marker(): string {
  return remoteRules?.bakaV2Marker || '^\\/\\/\\s*@baka-provider\\s+2';
}

/**
 * isBakaV2PluginScript：优先用下发 bakaV2Marker 匹配脚本首行，未加载或
 * 下发标记非法时回退内置默认标记（首行 '// @baka-provider 2'）。
 */
export async function isBakaV2PluginScript(script: string): Promise<boolean> {
  const markerText = getBakaV2Marker();
  try {
    return await isBakaV2ScriptViaCore(script, markerText);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  const marker = compileRulePattern(markerText) ?? /^\/\/\s*@baka-provider\s+2/;
  const firstLine = script.trim().split(/\r?\n/, 1)[0] ?? '';
  return marker.test(firstLine);
}
