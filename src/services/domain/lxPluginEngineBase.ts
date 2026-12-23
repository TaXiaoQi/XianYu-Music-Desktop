import type { PluginSource } from '../../types';
import { asRawRecord } from './pluginRawData';
import {
  ensurePluginFormatRules,
  getLoadedPluginFormatRules,
  getRemoteLxPatterns,
  getRemoteSongLevelErrorPatterns,
} from './pluginFormatRules';
import {
  isLxScriptViaCore,
  isSongLevelErrorViaCore,
  normalizeLxLyricResponseViaCore,
  normalizeLxMusicUrlViaCore,
  parseLxScriptInfoViaCore,
  isActionNotSupportedViaCore,
} from '../tauri/corePluginApi';

// ==================== 常量 ====================

export const REQUEST_TIMEOUT = 30000;

interface LxBaseGlobalScope {
  __lxSandboxedPlugins?: Set<string>;
  __lxPlugins?: Map<string, LxPluginState>;
}

const _g = (
  typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof window !== 'undefined' ? window : {})
) as typeof globalThis & LxBaseGlobalScope;
if (!_g.__lxSandboxedPlugins) {
  _g.__lxSandboxedPlugins = new Set<string>();
}
export const _sandboxedPlugins: Set<string> = _g.__lxSandboxedPlugins;

// ==================== 日志 ====================

const _logCallback: ((msg: string) => void) | null = null;

export function log(msg: string) {
  try { if (_logCallback) { _logCallback(msg); } } catch { /* ignore */ }
}

// ==================== 类型 ====================

interface LxSourceInfo {
  type: 'music';
  name?: string;
  actions: string[];
  qualitys: string[];
}

export interface LxInitInfo {
  sources: Record<string, LxSourceInfo>;
  openDevTools?: boolean;
}

export interface LxRequestPayload {
  source: string;
  action: 'musicUrl' | 'lyric' | 'pic';
  info: {
    type?: string;
    quality?: string;
    musicInfo: unknown;
  };
}

export interface LxPluginState {
  source: PluginSource;
  initInfo: LxInitInfo | null;
  status: 'loading' | 'ready' | 'error';
  errorMessage?: string;
  requestHandler: ((data: LxRequestPayload) => unknown) | null;
  lxApi: unknown;
  pendingRequests: Map<string, {
    resolve: (data: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>;
}

// ==================== 插件实例缓存 ====================

if (!_g.__lxPlugins) {
  _g.__lxPlugins = new Map<string, LxPluginState>();
}
export const lxPlugins: Map<string, LxPluginState> = _g.__lxPlugins;

// ==================== 通用工具 ====================

function pickString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return '';
}

export async function normalizeLxMusicUrlCoreFirst(response: unknown): Promise<string | null> {
  try {
    return await normalizeLxMusicUrlViaCore(response);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return normalizeLxMusicUrl(response);
}

export function normalizeLxMusicUrl(response: unknown): string | null {
  let musicUrl: unknown = response;
  if (typeof response === 'object' && response !== null) {
    const obj = asRawRecord(response);
    musicUrl = obj?.url ?? obj?.link ?? obj?.playUrl ?? '';
  } else if (typeof response === 'string' && /^\s*\{/.test(response)) {
    try {
      const parsed: unknown = JSON.parse(response);
      const obj = asRawRecord(parsed);
      if (obj) {
        const extracted = obj.url ?? obj.link ?? obj.playUrl ?? '';
        if (extracted) musicUrl = extracted;
      }
    } catch { /* 保持原样 */ }
  }
  if (typeof musicUrl !== 'string') return null;
  const cleaned = musicUrl.trim().replace(/^`+/, '').replace(/`+$/, '');
  if (cleaned.length === 0 || cleaned.length > 2048 || !/^https?:/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export async function normalizeLxLyricResponseCoreFirst(
  response: unknown,
): Promise<ReturnType<typeof normalizeLxLyricResponse>> {
  try {
    return await normalizeLxLyricResponseViaCore(response);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return normalizeLxLyricResponse(response);
}

export function normalizeLxLyricResponse(response: unknown): {
  lyric: string;
  tlyric: string | null;
  rlyric: string | null;
  lxlyric: string | null;
  yrc: string | null;
  qrc: string | null;
  eslrc: string | null;
} {
  const record = asRawRecord(response);
  if (!record) {
    throw new Error('lyric response is not an object');
  }

  const lyric = pickString(record.lyric, record.rawLrc, record.lrc);
  const tlyric = pickString(record.tlyric, record.translation, record.translateLyric);
  const rlyric = pickString(record.rlyric, record.romanization);
  const lxlyric = pickString(record.lxlyric);
  const yrc = pickString(record.yrc);
  const qrc = pickString(record.qrc);
  const eslrc = pickString(record.eslrc, record.enhancedLrc, record.enh_lrc);

  const keyList = Object.keys(record).join(',');
  log(`[normalizeLxLyricResponse] 插件返回字段 keys=[${keyList}] lyric=${lyric.length} lxlyric=${lxlyric.length} yrc=${yrc.length} qrc=${qrc.length} eslrc=${eslrc.length}`);
  if (lxlyric) log(`[normalizeLxLyricResponse] lxlyric 预览: ${lxlyric.substring(0, 200)}`);
  if (yrc) log(`[normalizeLxLyricResponse] yrc 预览: ${yrc.substring(0, 200)}`);
  if (qrc) log(`[normalizeLxLyricResponse] qrc 预览: ${qrc.substring(0, 200)}`);
  if (eslrc) log(`[normalizeLxLyricResponse] eslrc 预览: ${eslrc.substring(0, 200)}`);
  if (!lxlyric && !yrc && !qrc && !eslrc && lyric) {
    log(`[normalizeLxLyricResponse] lyric 预览: ${lyric.substring(0, 200)}`);
  }

  if (!lyric && !lxlyric && !yrc && !qrc && !eslrc) {
    throw new Error(`lyric response missing or empty: ${JSON.stringify(response).substring(0, 100)}`);
  }
  if (lyric.length > 51200 || lxlyric.length > 51200 || yrc.length > 51200 || qrc.length > 51200 || eslrc.length > 51200) {
    throw new Error('lyric response too large');
  }

  return {
    lyric,
    tlyric: tlyric.length < 51200 ? tlyric : null,
    rlyric: rlyric.length < 51200 ? rlyric : null,
    lxlyric: lxlyric.length < 51200 ? lxlyric : null,
    yrc: yrc.length < 51200 ? yrc : null,
    qrc: qrc.length < 51200 ? qrc : null,
    eslrc: eslrc.length < 51200 ? eslrc : null,
  };
}

// ==================== 歌曲级错误 ====================

export class LxSongLevelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LxSongLevelError';
  }
}

// 内置默认（fallback）：服务端 plugin_format_rules 下发规则不可用时使用。
// 首次调用会异步触发规则热更（ensurePluginFormatRules），加载成功后
// SONG_LEVEL_ERROR_PATTERNS 被下发规则覆盖，拉取失败保持内置默认。
const SONG_LEVEL_ERROR_PATTERNS = [
  /歌曲不存在/i,
  /歌曲已下架/i,
  /已?下架/i,
  /版权.{0,4}(限制|保护|原因)/i,
  /需要?登录/i,
  /地区限制/i,
  /需要?\s*(VIP|会员|付费)/i,
  /VIP歌曲/i,
  /会员歌曲/i,
  /付费歌曲/i,
  /无版权/i,
  /暂无版权/i,
];

export async function isSongLevelError(message: string): Promise<boolean> {
  const rules = getLoadedPluginFormatRules();
  const remoteList = rules?.songLevelErrorPatterns?.map(r => r?.pattern ?? '').filter(Boolean);
  const patternsJson = remoteList && remoteList.length > 0 ? JSON.stringify(remoteList) : undefined;
  try {
    return await isSongLevelErrorViaCore(message, patternsJson);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  const remote = getRemoteSongLevelErrorPatterns();
  const patterns = remote ?? SONG_LEVEL_ERROR_PATTERNS;
  return patterns.some(pattern => pattern.test(message));
}

// ==================== 脚本格式检测 ====================

export async function isLxPluginScript(script: string): Promise<boolean> {
  void ensurePluginFormatRules();
  const rules = getLoadedPluginFormatRules();
  try {
    return await isLxScriptViaCore(script, rules ? JSON.stringify(rules) : undefined);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  const trimmed = script.trim();

  const hasMusicFreeExport = /\bmodule\.exports\s*[.=]/.test(trimmed) ||
    /\bexports\s*\.\s*default\s*=/.test(trimmed);
  const hasMusicFreePlatform = /\bplatform\s*[=:]\s*['"]/.test(trimmed);
  const hasMusicFreeSearch = /\bsearch\s*[=:]\s*function|\.search\s*=\s*(async\s+)?\(/.test(trimmed);

  if (hasMusicFreeExport || (hasMusicFreePlatform && hasMusicFreeSearch)) return false;

  const remotePatterns = getRemoteLxPatterns();
  if (remotePatterns) {
    return remotePatterns.some(pattern => pattern.test(trimmed));
  }

  if (/\blx\s*\.\s*(on|send)\s*\(/.test(trimmed)) return true;
  if (/EVENT_NAMES\s*\.\s*request/.test(trimmed)) return true;
  if (/globalThis\s*\[\s*['"]lx['"]\s*]/.test(trimmed)) return true;
  if (/globalThis\s*\.\s*lx\b/.test(trimmed)) return true;
  if (/globalThis/.test(trimmed) && /\bEVENT_NAMES\b/.test(trimmed)) return true;

  if (/SERVER_SCRIPT_CONFIG/.test(trimmed)) return true;
  if (/\\u0053\\u0043\\u0052\\u0049\\u0050\\u0054\\u005f\\u004d\\u0044\\u0035/.test(trimmed)) return true;
  if (/\\u006c\\u0078/.test(trimmed) && /\\u0067\\u006c\\u006f\\u0062\\u0061\\u006c\\u0054\\u0068\\u0069\\u0073/.test(trimmed)) return true;
  if (/SCRIPT_MD5|MUSIC_QUALITY\s*=/.test(trimmed)) return true;

  return false;
}

export async function parseLxScriptInfoCoreFirst(
  script: string,
): Promise<ReturnType<typeof parseLxScriptInfo>> {
  try {
    return await parseLxScriptInfoViaCore(script);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return parseLxScriptInfo(script);
}

export async function isActionNotSupportedCoreFirst(message: string): Promise<boolean> {
  try {
    return await isActionNotSupportedViaCore(message);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return /action\s+not\s+support|not\s+support/i.test(message);
}

export function parseLxScriptInfo(script: string): {
  name: string; version: string; author: string; description: string; homepage: string;
} {
  const result = /^\/\*[\S|\s]+?\*\//.exec(script);
  if (!result) return { name: '', version: '', author: '', description: '', homepage: '' };

  const header = result[0];
  const infoArr = header.split(/\r?\n/);
  const rxp = /^\s?\*\s?@(\w+)\s(.+)$/;
  const infos: Record<string, string> = {};
  for (const line of infoArr) {
    const m = rxp.exec(line);
    if (!m) continue;
    infos[m[1]] = m[2].trim();
  }

  return {
    name: (infos.name || '').substring(0, 24),
    version: (infos.version || '').substring(0, 36),
    author: (infos.author || '').substring(0, 56),
    description: (infos.description || '').substring(0, 36),
    homepage: (infos.homepage || '').substring(0, 1024),
  };
}