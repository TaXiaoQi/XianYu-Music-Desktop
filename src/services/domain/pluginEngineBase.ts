import { normalizeQualityKey } from './qualityLadder';
import axios, {
  type AxiosAdapter,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import type { PluginRawItem, PluginSandboxMetadata } from './pluginRawData';
import qs from 'qs';
import { ref } from 'vue';
import type {
  PluginSource,
  QualityKey,
} from '../../types';
import { ALL_QUALITY_KEYS, ALL_QUALITY_KEYS_DESC, QUALITY_META, resolveOnlinePlayQuality } from '../../types';
import type { OnlineQualityFallbackBehavior } from '../../types';
import { callSandboxMethod } from './pluginSandboxManager';
import { qualityKeyToPluginString } from './pluginResultMappers';
import { pluginApi } from '../tauri/pluginApi';
import { errorText } from '../tauri/invoke';
import {
  extractPluginUserVariablesViaCore,
  inferActualQualityViaCore,
  isUnsupportedQualityViaCore,
  normalizePluginUserVariablesViaCore,
} from '../tauri/corePluginApi';

// ==================== 常量 ====================

const PLUGIN_SOURCES_KEY = 'xianyu_plugin_sources_v4';
const PLUGIN_SOURCES_KEY_LEGACY = 'xianyu_plugin_sources_v3';
export const MAX_PLUGIN_SIZE = 2 * 1024 * 1024;

export const BUILTIN_PLUGINS: Record<string, string> = {};

// ==================== 日志 ====================

let _logCallback: ((msg: string) => void) | null = null;

export function setLoggerCallback(cb: ((msg: string) => void) | null) {
  _logCallback = cb;
}

export function log(msg: string) {
  try { if (_logCallback) { _logCallback(msg); } } catch { /* ignore */ }
}

// ==================== 插件状态版本号 ====================
export const pluginsVersion = ref(0);

export function bumpPluginsVersion() {
  pluginsVersion.value += 1;
}

// ==================== 沙箱隔离配置 ====================

export const USE_SANDBOX = true;

export const _sandboxedPlugins = new Set<string>();

// ==================== Cookie 管理（模拟 Electron session.cookies）====================

function getCookiesForUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname;
    const parsedCookies: unknown = JSON.parse(localStorage.getItem('__plugin_cookies') || '{}');
    const cookieStore = parsedCookies && typeof parsedCookies === 'object' && !Array.isArray(parsedCookies)
      ? parsedCookies as Record<string, unknown>
      : {};
    const cookies: string[] = [];
    for (const [name, info] of Object.entries(cookieStore)) {
      const c = info && typeof info === 'object' ? info as Record<string, unknown> : null;
      if (c && typeof c.domain === 'string' && (domain.includes(c.domain) || c.domain.includes(domain))) {
        cookies.push(`${name}=${String(c.value)}`);
      }
    }
    return cookies.join('; ');
  } catch {
    return '';
  }
}

function captureCookiesFromResponse(url: string, responseHeaders: Record<string, string>) {
  try {
    const urlObj = new URL(url);
    const domain = urlObj.hostname;
    const parsedCookies: unknown = JSON.parse(localStorage.getItem('__plugin_cookies') || '{}');
    const cookieStore: Record<string, unknown> = parsedCookies && typeof parsedCookies === 'object' && !Array.isArray(parsedCookies)
      ? parsedCookies as Record<string, unknown>
      : {};
    const setCookie = responseHeaders['set-cookie'] || responseHeaders['Set-Cookie'];
    if (setCookie) {
      const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
      for (const c of cookies) {
        const parts = c.split(';')[0].split('=');
        if (parts.length >= 2) {
          const name = parts[0].trim();
          const value = parts.slice(1).join('=').trim();
          cookieStore[name] = { value, domain };
        }
      }
      localStorage.setItem('__plugin_cookies', JSON.stringify(cookieStore));
    }
  } catch { /* ignore */ }
}

// ==================== MusicFree 包注入（与 plugin.ts 第57~73行完全一致）====================

import { asRawRecord } from './pluginRawData';

async function tauriAdapter(config: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  try {
    const method = (config.method || 'GET').toUpperCase();

    let url = config.url || '';
    if (config.baseURL && !url.startsWith('http')) {
      url = config.baseURL + url;
    }

    const params = asRawRecord(config.params);
    if (params) {
      const cleanParams: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        cleanParams[key] = Array.isArray(value) ? value[0] : value;
      }
      const paramStr = qs.stringify(cleanParams);
      url += (url.includes('?') ? '&' : '?') + paramStr;
    }

    const headers: Record<string, string> = {};
    const headerSource = asRawRecord(config.headers);
    if (headerSource) {
      for (const [key, value] of Object.entries(headerSource)) {
        if (typeof value === 'string' && !['Accept-Encoding', 'Connection'].includes(key)) {
          headers[key] = value;
        }
      }
    }

    let body: string | undefined;
    if (config.data !== undefined && config.data !== null) {
      body = typeof config.data === 'string' ? config.data : JSON.stringify(config.data);
      if (body && body.length > 256 * 1024) {
        log(`[proxyAxios] 请求体过大 ${body.length} bytes，截断`);
        body = body.substring(0, 256 * 1024);
      }
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    if (!url || !url.startsWith('http')) {
      throw new Error(`Invalid URL: ${url || '(empty)'}`);
    }

    const cookieStr = getCookiesForUrl(url);
    if (cookieStr && !headers['Cookie'] && !headers['cookie']) {
      headers['Cookie'] = cookieStr;
    }

    log(`[tauriAdapter] ${method} ${url.substring(0, 150)}, headers=${JSON.stringify(headers).substring(0, 300)}, body=${body ? body.substring(0, 200) : '(none)'}`);
    const response = await pluginApi.pluginHttpRequest(method, url, headers, body);
    log(`[tauriAdapter] 响应: status=${response.status}, bodyLen=${response.body?.length ?? 0}, bodyPreview=${response.body?.substring(0, 200) ?? ''}`);

    if (response.headers) {
      captureCookiesFromResponse(url, response.headers);
    }

    let responseData: unknown;
    try {
      responseData = JSON.parse(response.body);
    } catch {
      responseData = response.body;
    }

    const axiosResponse: AxiosResponse = {
      data: responseData,
      status: response.status,
      statusText: response.status >= 200 && response.status < 300 ? 'OK' : 'Error',
      headers: response.headers,
      config,
    };

    const validateStatus = config.validateStatus || ((s: number) => s >= 200 && s < 300);
    if (!validateStatus(response.status)) {
      const error = new Error(`Request failed with status code ${response.status}`) as Error & { response?: AxiosResponse };
      error.response = axiosResponse;
      throw error;
    }

    return axiosResponse;
  } catch (e: unknown) {
    const errRecord = asRawRecord(e);
    if (errRecord?.response) throw e;
    const errMsg = errRecord && typeof errRecord.message === 'string' && errRecord.message
      ? errRecord.message
      : (typeof e === 'string' ? e : JSON.stringify(e)?.substring(0, 200)) || 'Tauri backend request failed';
    log(`[proxyAxios] 请求失败: ${errMsg}, url=${config.url?.substring(0, 80)}`);
    const error = new Error(errMsg) as Error & { config?: InternalAxiosRequestConfig };
    error.config = config;
    throw error;
  }
}

// ==================== MusicFree 包注入（与 plugin.ts 第15~46行完全一致）====================

const tauriAdapterBoundary: AxiosAdapter = tauriAdapter;
const proxyAxios = axios.create({
  adapter: tauriAdapterBoundary,
});

proxyAxios.defaults.timeout = 15000;

const _originalCreate = proxyAxios.create.bind(proxyAxios);
proxyAxios.create = (config?: AxiosRequestConfig) => {
  const inst = _originalCreate(config);
  inst.defaults.adapter = tauriAdapterBoundary;
  inst.defaults.timeout = 15000;
  inst.create = proxyAxios.create;
  return inst;
};

// ==================== 通用小工具 ====================

export function inferActualQualityFromPluginResult(
  result: unknown,
  urlLike: string,
  fallback?: QualityKey,
): QualityKey | undefined {
  const resultRecord = result && typeof result === 'object' ? result as Record<string, unknown> : null;
  const resultQuality = normalizeQualityKey(resultRecord?.quality);
  if (resultQuality) return resultQuality;

  const legacyToQuality: Record<string, QualityKey> = {
    low: '128k',
    standard: '128k',
    high: '320k',
    exhigh: '320k',
    super: 'flac',
    lossless: 'flac',
  };

  try {
    const url = new URL(urlLike);
    const candidates = ['quality', 'level', 'br', 'bitrate', 'rate']
      .map(key => url.searchParams.get(key))
      .filter((value): value is string => !!value);

    for (const raw of candidates) {
      const cleaned = raw.trim().replace(/[,`'"\s]+$/g, '');
      const normalized = normalizeQualityKey(cleaned);
      if (normalized) return normalized;

      const legacy = legacyToQuality[cleaned.toLowerCase()];
      if (legacy) return legacy;
    }
  } catch {
    // ignore invalid URL
  }

  return fallback;
}

export async function inferActualQualityFromPluginResultCoreFirst(
  result: unknown,
  urlLike: string,
  fallback?: QualityKey,
): Promise<QualityKey | undefined> {
  try {
    let resultJson = 'null';
    try {
      resultJson = JSON.stringify(result ?? null) ?? 'null';
    } catch { /* 无法序列化走 URL 推断 */ }
    const core = await inferActualQualityViaCore(resultJson, urlLike, fallback);
    if (core) return core as QualityKey;
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return inferActualQualityFromPluginResult(result, urlLike, fallback);
}

export function isUnsupportedQualityError(message: string): boolean {
  return /不支持.*音质|音质.*不支持|quality.*not\s+support|not\s+support.*quality/i.test(message);
}

export async function isUnsupportedQualityErrorCoreFirst(message: string): Promise<boolean> {
  try {
    return await isUnsupportedQualityViaCore(message);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return isUnsupportedQualityError(message);
}

export function buildNativePluginQualityPairs(
  quality: QualityKey | 'standard' | 'high' | 'lossless',
  fallbackBehavior: OnlineQualityFallbackBehavior,
  availableQualities: QualityKey[] | null,
): Array<{ pluginQ: string; qualityKey: QualityKey }> {
  const isQualityKey = (q: string): q is QualityKey => q in QUALITY_META;
  const pairs: Array<{ pluginQ: string; qualityKey: QualityKey }> = [];
  const seen = new Set<string>();
  const add = (qualityKey: QualityKey) => {
    const pluginQ = qualityKeyToPluginString(qualityKey);
    if (!seen.has(pluginQ)) {
      seen.add(pluginQ);
      pairs.push({ pluginQ, qualityKey });
    }
    if (QUALITY_META[qualityKey].isLossless && !seen.has('super')) {
      seen.add('super');
      pairs.push({ pluginQ: 'super', qualityKey });
    }
  };

  if (isQualityKey(quality) && availableQualities && availableQualities.length > 0) {
    resolveOnlinePlayQuality(quality, availableQualities, fallbackBehavior).forEach(add);
  } else if (isQualityKey(quality)) {
    if (fallbackBehavior === 'pause') {
      add(quality);
    } else if (fallbackBehavior === 'higher') {
      const startIdx = ALL_QUALITY_KEYS.indexOf(quality);
      if (startIdx >= 0) {
        for (let i = startIdx; i < ALL_QUALITY_KEYS.length; i++) add(ALL_QUALITY_KEYS[i]);
      } else {
        add(quality);
      }
    } else {
      const startIdx = ALL_QUALITY_KEYS_DESC.indexOf(quality);
      if (startIdx >= 0) {
        for (let i = startIdx; i < ALL_QUALITY_KEYS_DESC.length; i++) add(ALL_QUALITY_KEYS_DESC[i]);
      } else {
        add(quality);
      }
    }
  } else if (quality === 'lossless') {
    add('flac');
  } else if (quality === 'high') {
    add('320k');
  } else {
    add('128k');
  }

  return pairs;
}

export function isBilibiliSource(source: PluginSource): boolean {
  return source.name === 'bilibili' || String(source.id || '').includes('bilibili');
}

// ==================== 用户变量（类型 + 规范化 + 静态提取） ====================

export interface PluginUserVariable {
  name: string;
  title?: string;
  type?: 'text' | 'password' | 'select';
  defaultValue?: string;
  options?: string[];
  description?: string;
  placeholder?: string;
  required?: boolean;
}

export async function normalizePluginUserVariablesCoreFirst(raw: unknown): Promise<PluginUserVariable[]> {
  try {
    let rawJson = 'null';
    try {
      rawJson = JSON.stringify(raw ?? null) ?? 'null';
    } catch { /* 无法序列化走本地 */ }
    return await normalizePluginUserVariablesViaCore(rawJson);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return normalizePluginUserVariables(raw);
}

export function normalizePluginUserVariables(raw: unknown): PluginUserVariable[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.entries(raw as Record<string, unknown>).map(([key, value]) => (
        value && typeof value === 'object'
          ? { name: key, ...(value as Record<string, unknown>) }
          : { name: key, defaultValue: value }
      ))
      : [];

  return list
    .map((item): PluginUserVariable | null => {
      if (!item || typeof item !== 'object') return null;
      const v = item as Record<string, unknown>;
      const name = String(v.key ?? v.name ?? v.id ?? '').trim();
      if (!name) return null;

      const rawType = String(v.type ?? v.inputType ?? '').toLowerCase();
      const type: PluginUserVariable['type'] = rawType === 'password'
        ? 'password'
        : rawType === 'select'
          ? 'select'
          : 'text';

      const rawOptions = Array.isArray(v.options)
        ? v.options
        : Array.isArray(v.enums)
          ? v.enums
          : [];
      const options = rawOptions
        .map((option: unknown) => {
          if (typeof option === 'string') return option;
          if (option && typeof option === 'object') {
            const record = option as Record<string, unknown>;
            return String(record.value ?? record.key ?? record.label ?? record.name ?? '').trim();
          }
          return String(option ?? '').trim();
        })
        .filter(Boolean);

      const defaultValue = v.defaultValue ?? v.default ?? v.value;
      const titleFromName = (typeof v.name === 'string' && v.name !== name) ? v.name : undefined;
      return {
        name,
        title: typeof v.title === 'string'
          ? v.title
          : typeof v.label === 'string'
            ? v.label
            : titleFromName,
        type,
        defaultValue: defaultValue === undefined || defaultValue === null ? undefined : String(defaultValue),
        options,
        description: typeof v.description === 'string'
          ? v.description
          : typeof v.desc === 'string'
            ? v.desc
            : typeof v.remark === 'string'
              ? v.remark
              : undefined,
        placeholder: typeof v.placeholder === 'string'
          ? v.placeholder
          : typeof v.hint === 'string'
            ? v.hint
            : undefined,
        required: Boolean(v.required),
      };
    })
    .filter((item): item is PluginUserVariable => Boolean(item));
}

function extractStringProperty(source: string, prop: string): string | undefined {
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`(?:^|[,\\s])${escaped}\\s*:\\s*(['"\`])([\\s\\S]*?)\\1`));
  return match?.[2]?.trim() || undefined;
}

function extractBooleanProperty(source: string, prop: string): boolean | undefined {
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`(?:^|[,\\s])${escaped}\\s*:\\s*(true|false)`));
  return match ? match[1] === 'true' : undefined;
}

function extractBalancedArray(script: string, key: string): string | null {
  const keyIndex = script.indexOf(key);
  if (keyIndex < 0) return null;
  const colonIndex = script.indexOf(':', keyIndex + key.length);
  if (colonIndex < 0) return null;
  const start = script.indexOf('[', colonIndex + 1);
  if (start < 0) return null;

  let depth = 0;
  let quote: '"' | '\'' | '`' | null = null;
  let escaped = false;
  for (let i = start; i < script.length; i += 1) {
    const ch = script[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[') depth += 1;
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) return script.slice(start, i + 1);
    }
  }
  return null;
}

export async function extractPluginUserVariablesFromScriptCoreFirst(
  script: string,
): Promise<PluginUserVariable[]> {
  try {
    return await extractPluginUserVariablesViaCore(script);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  return extractPluginUserVariablesFromScript(script);
}

export function extractPluginUserVariablesFromScript(script: string): PluginUserVariable[] {
  const arraySource = extractBalancedArray(script, 'userVariables');
  if (!arraySource) return [];

  const raw = [...arraySource.matchAll(/\{([\s\S]*?)\}/g)]
    .map((match) => {
      const body = match[1];
      const key = extractStringProperty(body, 'key');
      const name = extractStringProperty(body, 'name');
      const id = extractStringProperty(body, 'id');
      if (!key && !name && !id) return null;
      return {
        key,
        name,
        id,
        title: extractStringProperty(body, 'title'),
        label: extractStringProperty(body, 'label'),
        type: extractStringProperty(body, 'type') || extractStringProperty(body, 'inputType'),
        defaultValue: extractStringProperty(body, 'defaultValue'),
        default: extractStringProperty(body, 'default'),
        value: extractStringProperty(body, 'value'),
        description: extractStringProperty(body, 'description'),
        desc: extractStringProperty(body, 'desc'),
        remark: extractStringProperty(body, 'remark'),
        placeholder: extractStringProperty(body, 'placeholder'),
        hint: extractStringProperty(body, 'hint'),
        required: extractBooleanProperty(body, 'required'),
      };
    })
    .filter(Boolean);

  return normalizePluginUserVariables(raw);
}

// ==================== 插件实例类型与全局缓存 ====================

export interface PluginInstance {
  source: PluginSource;
  instance: IPluginInstance;
  script: string;
}

export interface IPluginInstance {
  platform: string;
  version?: string;
  appVersion?: string;
  srcUrl?: string;
  author?: string;
  description?: string;
  supportedSearchType?: string[];
  defaultSearchType?: string;
  userVariables?: PluginUserVariable[];
  cacheControl?: string;
  primaryKey?: string[];
  hints?: Record<string, string[]>;
  supportedQualities?: string[];
  search?: (query: string, page: number, type: string) => Promise<unknown>;
  getMediaSource?: (musicItem: PluginRawItem, quality: string) => Promise<unknown>;
  getMvSource?: (musicItem: PluginRawItem, videoQuality?: string) => Promise<unknown>;
  getMusicInfo?: (musicItem: PluginRawItem) => Promise<unknown>;
  getLyric?: (musicItem: PluginRawItem) => Promise<unknown>;
  getAlbumInfo?: (albumItem: PluginRawItem, page: number) => Promise<unknown>;
  getArtistWorks?: (artistItem: PluginRawItem, page: number, type: string) => Promise<unknown>;
  getTopLists?: () => Promise<unknown>;
  getTopListDetail?: (topListItem: PluginRawItem, page: number) => Promise<unknown>;
  importMusicSheet?: (urlLike: string) => Promise<unknown>;
  importMusicItem?: (urlLike: string) => Promise<unknown>;
  // am（animemusic/1）歌单导入：返回 {id,title,cover,creator,desc,total,list}
  importPlaylist?: (urlOrText: string) => Promise<unknown>;
  getMusicSheetInfo?: (sheetItem: PluginRawItem, page: number) => Promise<unknown>;
  getRecommendSheetTags?: () => Promise<unknown>;
  getRecommendSheetsByTag?: (tagItem: PluginRawItem | null, page: number) => Promise<unknown>;
  getArtistInfo?: (artistItem: PluginRawItem) => Promise<unknown>;
  getMusicComments?: (musicItem: PluginRawItem, page?: number) => Promise<unknown>;
  getMusicDetailPageUrl?: (musicItem: PluginRawItem) => Promise<unknown>;
}

type PluginGlobalScope = typeof globalThis & {
  __pluginInstances?: Map<string, PluginInstance>;
  __pluginInstanceErrors?: Map<string, string>;
  __userVarDefsCache?: Map<string, PluginUserVariable[]>;
};

const _globalScope = (
  typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof window !== 'undefined' ? window : {})
) as PluginGlobalScope;
if (!_globalScope.__pluginInstances) {
  _globalScope.__pluginInstances = new Map<string, PluginInstance>();
}
export const pluginInstances: Map<string, PluginInstance> = _globalScope.__pluginInstances;

if (!_globalScope.__pluginInstanceErrors) {
  _globalScope.__pluginInstanceErrors = new Map<string, string>();
}
export const pluginInstanceErrors: Map<string, string> = _globalScope.__pluginInstanceErrors;

if (!_globalScope.__userVarDefsCache) {
  _globalScope.__userVarDefsCache = new Map<string, PluginUserVariable[]>();
}
export const userVarDefsCache: Map<string, PluginUserVariable[]> = _globalScope.__userVarDefsCache;

// ==================== 用户变量定义缓存读取 ====================

export function getNormalizedCachedUserVariables(pluginId: string): PluginUserVariable[] {
  const cached = userVarDefsCache.get(pluginId);
  if (!cached) return [];
  const normalized = normalizePluginUserVariables(cached);
  if (normalized.length > 0 && normalized !== cached) {
    userVarDefsCache.set(pluginId, normalized);
  }
  return normalized;
}

// ==================== 沙箱代理实例 ====================

export function createSandboxProxy(
  pluginId: string,
  metadata: PluginSandboxMetadata,
  normalizedUserVariables?: PluginUserVariable[],
): IPluginInstance {
  const allMethodNames = [
    'search', 'getMediaSource', 'getMvSource', 'getMusicInfo', 'getLyric',
    'getAlbumInfo', 'getArtistWorks', 'getTopLists', 'getTopListDetail',
    'importMusicSheet', 'importMusicItem', 'getMusicSheetInfo',
    'getRecommendSheetTags', 'getRecommendSheetsByTag',
    'getArtistInfo', 'getMusicComments', 'getMusicDetailPageUrl',
  ];

  const availableMethods: string[] = Array.isArray(metadata._availableMethods)
    ? metadata._availableMethods
    : allMethodNames;

  const proxy: IPluginInstance & Record<string, unknown> = {
    platform: String(metadata.platform ?? ''),
    version: metadata.version || undefined,
    appVersion: metadata.appVersion || undefined,
    srcUrl: metadata.srcUrl || undefined,
    author: metadata.author || undefined,
    description: metadata.description || undefined,
    primaryKey: metadata.primaryKey ?? undefined,
    cacheControl: metadata.cacheControl || undefined,
    supportedSearchType: metadata.supportedSearchType ?? undefined,
    defaultSearchType: metadata.defaultSearchType || undefined,
    userVariables: normalizedUserVariables ?? normalizePluginUserVariables(metadata.userVariables),
    hints: metadata.hints ?? undefined,
    supportedQualities: Array.isArray(metadata.supportedQualities)
      ? metadata.supportedQualities.filter((q): q is string => typeof q === 'string')
      : undefined,
  };

  for (const method of availableMethods) {
    proxy[method] = async (...args: unknown[]) => {
      return callSandboxMethod(pluginId, method, args, method === 'getLyric' ? 8000 : 30000);
    };
  }

  return proxy;
}

// ==================== 用户变量值存取（纯 localStorage 读写，供沙箱 Provider 与外部使用） ====================

export const userVarKey = (pluginId: string) => `xianyu_plugin_user_vars_${pluginId}`;

// 用户变量值进程内缓存：以原始字符串为键，未变化时免 JSON.parse 与重复日志；
// 仍每次读 localStorage（内存级开销，外部直接改写也能感知），返回浅拷贝防调用方改写污染缓存
const userVarValuesCache = new Map<string, { raw: string; values: Record<string, string> }>();

export function getPluginUserVariableValues(pluginId: string): Record<string, string> {
  try {
    const storageKey = userVarKey(pluginId);
    const raw = localStorage.getItem(storageKey);
    const cached = userVarValuesCache.get(storageKey);
    if (raw === null) {
      if (!cached || cached.raw !== '') {
        log(`[getPluginUserVariableValues] pluginId=${pluginId.substring(0, 12)}... localStorage无值 (key=${storageKey.substring(0, 40)}...)`);
        userVarValuesCache.set(storageKey, { raw: '', values: {} });
      }
      return {};
    }
    if (cached && cached.raw === raw) return { ...cached.values };
    const parsed = JSON.parse(raw);
    const keys = Object.keys(parsed);
    log(`[getPluginUserVariableValues] pluginId=${pluginId.substring(0, 12)}... storageKey=${storageKey.substring(0, 40)}... keys=[${keys.join(',')}] count=${keys.length}`);
    userVarValuesCache.set(storageKey, { raw, values: parsed });
    return { ...parsed };
  } catch (e) {
    log(`[getPluginUserVariableValues] pluginId=${pluginId.substring(0, 12)}... 读取异常: ${errorText(e)}`);
  }
  return {};
}

// ==================== 插件存储读取（纯 localStorage 读写，作为叶子被存储/用户变量等子模块复用） ====================

export function readPluginsFromLocalStorage(): PluginSource[] {
  try {
    const raw = localStorage.getItem(PLUGIN_SOURCES_KEY);
    if (raw) return JSON.parse(raw);

    const legacyRaw = localStorage.getItem(PLUGIN_SOURCES_KEY_LEGACY);
    if (legacyRaw) {
      const legacyPlugins = JSON.parse(legacyRaw);
      localStorage.setItem(PLUGIN_SOURCES_KEY, legacyRaw);
      localStorage.removeItem(PLUGIN_SOURCES_KEY_LEGACY);
      return legacyPlugins;
    }

    return [];
  } catch {
    return [];
  }
}

export function getStoredPlugins(): PluginSource[] {
  return readPluginsFromLocalStorage();
}

export function setStoredPlugins(plugins: PluginSource[]): void {
  localStorage.setItem(PLUGIN_SOURCES_KEY, JSON.stringify(plugins));
}

// ==================== 插件 id 别名表（旧 id → 现行 id） ====================

// 插件 id 是脚本内容哈希：更新即换 id 并删除旧条目，收藏/播放队列里存的
// 旧 pluginId 靠这张表换算，避免来源标签降级「在线」、播放解析走启发式
// 修复（键名与移动端一致，便于排查）
const PLUGIN_ID_ALIASES_KEY = 'xianyu_plugin_id_aliases_v1';

let _aliasCacheRaw: string | null = null;
let _aliasCache: Record<string, string> = {};

export function readPluginIdAliases(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PLUGIN_ID_ALIASES_KEY);
    if (raw === _aliasCacheRaw) return _aliasCache;
    const parsed = raw ? JSON.parse(raw) : {};
    _aliasCacheRaw = raw;
    _aliasCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    _aliasCacheRaw = null;
    _aliasCache = {};
  }
  return _aliasCache;
}

export function writePluginIdAliases(aliases: Record<string, string>): void {
  try {
    const json = JSON.stringify(aliases);
    localStorage.setItem(PLUGIN_ID_ALIASES_KEY, json);
    _aliasCacheRaw = json;
    _aliasCache = aliases;
  } catch { /* ignore */ }
}