
import { tauriInvoke } from '../tauri/invoke';
import {
  runtimeAuthBannedUntilViaCore,
  runtimeAuthRecordFailureViaCore,
  runtimeAuthRecordSuccessViaCore,
} from '../tauri/corePluginApi';
import {
  failureBanTtl,
  matchesFailurePatterns,
  pluginFailurePolicy,
} from './pluginFailurePolicy';
import type { LxScriptInfo } from './pluginSandboxTypes';
import type { LxInitInfo } from './lxPluginEngineBase';
import { asRawRecord, type PluginSandboxMetadata } from './pluginRawData';
import type { PluginEngineLogContract } from '../tauri/contracts';
import { randomizePinnedDeviceIdentity } from './pluginSandbox.deviceIdentity';

const _logCallback: ((msg: string) => void) | null = null;

function log(msg: string) {
  try { if (_logCallback) { _logCallback(msg); } } catch { /* ignore */ }
}

let _lastSandboxError: string | null = null;

export function clearLastSandboxError(): void {
  _lastSandboxError = null;
}

export function getLastSandboxError(): string | null {
  return _lastSandboxError;
}

// ==================== 类型 ====================

interface ManagedEntry {
  pluginId: string;
  format: 'musicfree' | 'lx';
  ready: boolean;
  instance: PluginSandboxMetadata | null;
}

// ==================== 状态 ====================

const _entries = new Map<string, ManagedEntry>();
const _aliases = new Map<string, string>();

function resolveSandboxId(pluginId: string): string {
  return _aliases.get(pluginId) || pluginId;
}

// ==================== 用户变量提供器 ====================

let _userVarsProvider: ((pluginId: string) => Record<string, string>) | null = null;

export function setUserVarsProvider(provider: ((pluginId: string) => Record<string, string>) | null) {
  _userVarsProvider = provider;
}

// ==================== 日志回放 ====================

function emitEngineLogs(logs: PluginEngineLogContract[] | null | undefined): void {
  if (!logs || !Array.isArray(logs)) return;
  for (const entry of logs) {
    const level = entry.level || 'log';
    const msg = entry.message || '';
    if (level === 'error') console.error(msg);
    else if (level === 'warn') console.warn(msg);
    else console.log(msg);
    if (msg.includes('播放源错误') || msg.includes('播放链接失败') || msg.includes('PlayAuth') || msg.includes('playauth')) {
      _lastSandboxError = msg;
    }
    try { _logCallback?.(msg); } catch { /* ignore */ }
  }
}

// ==================== 旧数据一次性迁移 ====================

const MIGRATION_FLAG_KEY = '__plugin_store_migrated_to_backend';

async function migrateLegacyStoreOnce(): Promise<void> {
  try {
    if (localStorage.getItem(MIGRATION_FLAG_KEY)) return;

    const cookies: Record<string, { value: string; domain: string }> = {};
    try {
      const parsedCookies: unknown = JSON.parse(localStorage.getItem('__plugin_cookies') || '{}');
      const rawCookies = asRawRecord(parsedCookies) ?? {};
      for (const [name, info] of Object.entries(rawCookies)) {
        const c = asRawRecord(info);
        if (c && typeof c.value === 'string' && typeof c.domain === 'string') {
          cookies[name] = { value: c.value, domain: c.domain };
        }
      }
    } catch { /* ignore malformed cookie store */ }

    const storage: Record<string, string> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('__plugin_storage_')) {
          const value = localStorage.getItem(key);
          if (value !== null) storage[key.slice('__plugin_storage_'.length)] = value;
        }
      }
    } catch { /* ignore */ }

    await tauriInvoke('plugin_engine_store_import', { payload: { cookies, storage } });
    localStorage.setItem(MIGRATION_FLAG_KEY, String(Date.now()));
    if (Object.keys(cookies).length > 0 || Object.keys(storage).length > 0) {
      log(`插件存储已迁移到后端: ${Object.keys(cookies).length} cookies, ${Object.keys(storage).length} storage keys`);
    }
  } catch (e) {
    console.warn('[PluginSandbox] 插件存储迁移失败:', e);
  }
}

void migrateLegacyStoreOnce();

// ==================== 公开 API ====================

export async function loadMusicFreeInSandbox(
  pluginId: string,
  script: string,
  userVariables: Record<string, string>,
): Promise<PluginSandboxMetadata> {
  if (_entries.has(pluginId)) {
    await destroySandbox(pluginId);
  }

  const script2 = randomizePinnedDeviceIdentity(script);

  const result = await tauriInvoke('plugin_engine_load_musicfree', {
    pluginId,
    script: script2,
    userVarsJson: JSON.stringify(userVariables || {}),
  });
  emitEngineLogs(result.logs);
  if (!result.ok) {
    _entries.delete(pluginId);
    throw new Error(result.error || '插件加载失败');
  }
  _entries.set(pluginId, {
    pluginId,
    format: 'musicfree',
    ready: true,
    instance: (asRawRecord(result.metadata) ?? null) as PluginSandboxMetadata | null,
  });
  return (asRawRecord(result.metadata) ?? {}) as PluginSandboxMetadata;
}

export function linkSandboxAlias(aliasId: string, targetId: string): void {
  if (!aliasId || !targetId || aliasId === targetId) return;
  if (!_entries.has(targetId)) return;
  _aliases.set(aliasId, targetId);
  log(`沙箱别名已注册: ${aliasId.substring(0, 12)}... -> ${targetId.substring(0, 12)}...`);
}

export async function loadLxInSandbox(
  pluginId: string,
  script: string,
  scriptInfo: LxScriptInfo,
): Promise<LxInitInfo | null> {
  if (_entries.has(pluginId)) {
    await destroySandbox(pluginId);
  }

  const result = await tauriInvoke('plugin_engine_load_lx', {
    pluginId,
    script,
    scriptInfoJson: JSON.stringify(scriptInfo || {}),
  });
  emitEngineLogs(result.logs);
  if (!result.ok) {
    _entries.delete(pluginId);
    throw new Error(result.error || 'LX 插件初始化失败');
  }
  _entries.set(pluginId, {
    pluginId,
    format: 'lx',
    ready: true,
    instance: (asRawRecord(result.metadata) ?? null) as PluginSandboxMetadata | null,
  });
  return (asRawRecord(result.metadata) ?? null) as LxInitInfo | null;
}

function toCloneableArgs(args: unknown[]): unknown[] {
  return args.map((arg) => {
    if (arg === null || arg === undefined) return arg;
    const type = typeof arg;
    if (type === 'string' || type === 'number' || type === 'boolean') return arg;
    if (type === 'function' || type === 'symbol') return null;

    try {
      return JSON.parse(JSON.stringify(arg));
    } catch {
      console.warn('[PluginSandbox] 参数无法序列化，已置空:', type);
      return null;
    }
  });
}

// ==================== 插件鉴权失效熔断（口径单点：Core failure_ledger） ====================
// TTL 表取自 Core fixture（pluginFailurePolicy.ts）：30s 基数、第 5 次连续
// 失败起逐级翻倍、上限 600s（统一口径行为变化：原 300s → 600s，Mobile
// 源级持久失败档 10min 映射为 Auth 递增上限；低 streak 行为不变）。
const _authBannedUntil = new Map<string, number>();
const _authFailStreak = new Map<string, number>();
const AUTH_BAN_THRESHOLD = pluginFailurePolicy.ttl.auth.threshold;

// 指数退避：30s → 1m → 2m → … → 600s 封顶（Core failure_ledger ban_ttl 表）。
// 偶发鉴权抖动快速恢复，持续失效时逐级拉长挡连环刷（与移动端 _banTtlFor 一致）。
function authBanTtlMs(streak: number): number {
  return failureBanTtl('auth', streak) * 1000;
}

function authBanWaitLabel(until: number): string {
  const secs = Math.min(Math.max(Math.round((until - Date.now()) / 1000), 1), 3600);
  if (secs < 60) return `${secs} 秒`;
  return `${Math.ceil(secs / 60)} 分钟`;
}

// 三端统一鉴权失效关键词（Core failure_ledger 策略表；含 playauth 并集）
export const SANDBOX_AUTH_FAIL_RE = new RegExp(
  pluginFailurePolicy.classification.patterns.auth.join('|'),
  'i',
);

function isAuthError(msg: string): boolean {
  return SANDBOX_AUTH_FAIL_RE.test(msg);
}

function isPluginAuthBanned(pluginId: string): boolean {
  const until = _authBannedUntil.get(pluginId);
  if (until === undefined) return false;
  if (Date.now() > until) {
    _authBannedUntil.delete(pluginId);
    _authFailStreak.set(pluginId, 0);
    return false;
  }
  return true;
}

// 能力型报错（账号/卡密不支持某平台或音质）：与鉴权无关，不计入鉴权熔断，
// 否则「卡密不支持该平台或音质」会把卡密实际可用的平台也一并熔断
// （口径单点：Core failure_ledger，classify 顺序 capability 先于 auth）
function isCapabilityError(msg: string): boolean {
  return matchesFailurePatterns(msg, 'capability');
}

function markAuthFailureLocal(pluginId: string, msg: string): void {
  if (isCapabilityError(msg)) return;
  // 熔断期间被挡住的重试会再次走到这里（错误同样含鉴权关键词），
  // 不刷新熔断截止时间，否则「一直点播放就永远熔断」。
  if (isPluginAuthBanned(pluginId)) return;
  const streak = (_authFailStreak.get(pluginId) ?? 0) + 1;
  _authFailStreak.set(pluginId, streak);
  if (streak >= AUTH_BAN_THRESHOLD) {
    const until = Date.now() + authBanTtlMs(streak);
    _authBannedUntil.set(pluginId, until);
    console.warn(`[plugin] ${pluginId} 鉴权连续失败 ${streak} 次，熔断 ${authBanWaitLabel(until)}: ${msg}`);
  }
}

// ==================== Core 优先鉴权熔断（本地 Map 仅 fallback） ====================

async function pluginAuthBannedUntilCoreFirst(pluginId: string): Promise<number | null> {
  try {
    return await runtimeAuthBannedUntilViaCore(pluginId);
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  if (isPluginAuthBanned(pluginId)) return _authBannedUntil.get(pluginId) ?? null;
  return null;
}

async function markAuthFailure(pluginId: string, msg: string): Promise<void> {
  if (isCapabilityError(msg)) return;
  if ((await pluginAuthBannedUntilCoreFirst(pluginId)) !== null) return;
  try {
    const outcome = await runtimeAuthRecordFailureViaCore(pluginId, msg);
    if (outcome?.bannedUntilMs != null) {
      console.warn(
        `[plugin] ${pluginId} 鉴权连续失败 ${outcome.streak} 次，熔断 ${authBanWaitLabel(outcome.bannedUntilMs)}: ${msg}`,
      );
    }
    return;
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  markAuthFailureLocal(pluginId, msg);
}

async function recordAuthSuccessCoreFirst(pluginId: string): Promise<void> {
  try {
    await runtimeAuthRecordSuccessViaCore(pluginId);
    return;
  } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
  _authFailStreak.set(pluginId, 0);
}

export async function callSandboxMethod(
  pluginId: string,
  method: string,
  args: unknown[],
  timeout = 30000,
): Promise<unknown> {
  const sandboxId = resolveSandboxId(pluginId);
  const entry = _entries.get(sandboxId);
  if (!entry) {
    throw new Error(`沙箱不存在: ${pluginId}`);
  }
  if (!entry.ready) {
    throw new Error(`沙箱未就绪: ${pluginId}`);
  }
  if (method === 'request') {
    const bannedUntil = await pluginAuthBannedUntilCoreFirst(sandboxId);
    if (bannedUntil !== null) {
      throw new Error(`音源鉴权失效已临时熔断（${authBanWaitLabel(bannedUntil)}后自动重试）: ${sandboxId}`);
    }
  }

  const freshUserVars = _userVarsProvider?.(pluginId) || {};

  const result = await tauriInvoke('plugin_engine_call', {
    pluginId: sandboxId,
    method,
    argsJson: JSON.stringify(toCloneableArgs(args)),
    userVarsJson: JSON.stringify(freshUserVars),
    timeoutMs: timeout,
  });
  emitEngineLogs(result.logs);
  if (!result.ok) {
    const err = result.error || '方法调用失败';
    if (method === 'request' && isAuthError(err)) {
      await markAuthFailure(sandboxId, err);
    }
    throw new Error(err);
  }
  if (method === 'request') await recordAuthSuccessCoreFirst(sandboxId);
  return result.data;
}

export async function destroySandbox(pluginId: string): Promise<void> {
  const sandboxId = resolveSandboxId(pluginId);
  const entry = _entries.get(sandboxId);
  if (!entry) return;

  for (const [alias, target] of [..._aliases]) {
    if (alias === pluginId || target === sandboxId) {
      _aliases.delete(alias);
    }
  }

  try {
    await tauriInvoke('plugin_engine_destroy', { pluginId: sandboxId });
  } catch { /* ignore */ }

  _entries.delete(sandboxId);
  log(`沙箱已销毁: ${sandboxId}`);
}

export function isSandboxReady(pluginId: string): boolean {
  const entry = _entries.get(resolveSandboxId(pluginId));
  return !!entry?.ready;
}

export function getSandboxInstance(pluginId: string): PluginSandboxMetadata | null {
  const entry = _entries.get(resolveSandboxId(pluginId));
  return entry?.instance || null;
}
