// Core 插件规则 / 失败策略 / 设置分节合并 Tauri 命令封装。
// 运行时 Core 优先；IPC 不可用（测试/离线/旧版本）时由调用方走本地 fallback。
import { tauriInvoke } from './invoke';

export function detectFormatViaCore(script: string): Promise<string> {
  return tauriInvoke('plugin_detect_format_core', { script });
}

export function isLxScriptViaCore(
  script: string,
  rulesJson?: string | null,
): Promise<boolean> {
  return tauriInvoke('plugin_is_lx_script_core', { script, rulesJson });
}

export function isBakaV2ScriptViaCore(
  script: string,
  marker?: string | null,
): Promise<boolean> {
  return tauriInvoke('plugin_is_baka_v2_script_core', { script, marker });
}

export function isSongLevelErrorViaCore(
  message: string,
  patternsJson?: string | null,
): Promise<boolean> {
  return tauriInvoke('plugin_is_song_level_error_core', { message, patternsJson });
}

export function classifyFailureViaCore(message: string): Promise<string> {
  return tauriInvoke('plugin_classify_failure_core', { message });
}

export function failureBanTtlViaCore(
  cls: string,
  consecutiveFailures: number,
): Promise<number> {
  return tauriInvoke('plugin_failure_ban_ttl_core', { class: cls, consecutiveFailures });
}

// ===== 插件运行时规则 / 状态机（Core plugins::runtime_rules）=====
// 主路径走 Core Tauri 命令；宿主不可用（测试/旧版本）时调用方捕获异常走本地 fallback。

export interface CorePluginUserVariable {
  name: string;
  title?: string;
  type?: 'text' | 'password' | 'select';
  defaultValue?: string;
  options?: string[];
  description?: string;
  placeholder?: string;
  required?: boolean;
}

export interface CoreLxScriptInfo {
  name: string;
  version: string;
  author: string;
  description: string;
  homepage: string;
}

export interface CoreLxLyricResponse {
  lyric: string;
  tlyric: string | null;
  rlyric: string | null;
  lxlyric: string | null;
  yrc: string | null;
  qrc: string | null;
  eslrc: string | null;
}

export interface CoreAuthFailureOutcome {
  streak: number;
  bannedUntilMs: number | null;
}

function parseJsonString(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Core 返回的 JSON 无法解析');
  }
}

function asCoreUserVariableList(raw: string): CorePluginUserVariable[] {
  const parsed = parseJsonString(raw);
  if (!Array.isArray(parsed)) throw new Error('Core 用户变量列表形状无效');
  return parsed.filter(
    (item): item is CorePluginUserVariable =>
      !!item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string',
  );
}

export async function normalizePluginUserVariablesViaCore(
  rawJson: string,
): Promise<CorePluginUserVariable[]> {
  const raw = await tauriInvoke('plugin_normalize_user_variables_core', { rawJson });
  return asCoreUserVariableList(String(raw ?? '[]'));
}

export async function extractPluginUserVariablesViaCore(
  script: string,
): Promise<CorePluginUserVariable[]> {
  const raw = await tauriInvoke('plugin_extract_user_variables_core', { script });
  return asCoreUserVariableList(String(raw ?? '[]'));
}

export async function parseLxScriptInfoViaCore(script: string): Promise<CoreLxScriptInfo> {
  const raw = await tauriInvoke('plugin_parse_lx_script_info_core', { script });
  const parsed = parseJsonString(String(raw ?? '{}'));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Core LX 脚本头形状无效');
  }
  return parsed as CoreLxScriptInfo;
}

export async function normalizeLxMusicUrlViaCore(response: unknown): Promise<string | null> {
  let responseJson: string;
  try {
    responseJson = JSON.stringify(response ?? null) ?? 'null';
  } catch {
    responseJson = 'null';
  }
  const result = await tauriInvoke('plugin_normalize_lx_music_url_core', { responseJson });
  return typeof result === 'string' ? result : null;
}

export async function normalizeLxLyricResponseViaCore(
  response: unknown,
): Promise<CoreLxLyricResponse> {
  let responseJson: string;
  try {
    responseJson = JSON.stringify(response ?? null) ?? 'null';
  } catch {
    responseJson = 'null';
  }
  const raw = await tauriInvoke('plugin_normalize_lx_lyric_response_core', { responseJson });
  const parsed = parseJsonString(String(raw ?? '{}'));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Core LX 歌词响应形状无效');
  }
  return parsed as CoreLxLyricResponse;
}

export async function inferActualQualityViaCore(
  resultJson: string | null,
  url: string,
  fallback?: string,
): Promise<string> {
  const result = await tauriInvoke('plugin_infer_actual_quality_core', {
    resultJson,
    url,
    fallback: fallback ?? null,
  });
  return String(result ?? '');
}

export async function isActionNotSupportedViaCore(message: string): Promise<boolean> {
  return tauriInvoke('plugin_is_action_not_supported_core', { message });
}

export async function isUnsupportedQualityViaCore(message: string): Promise<boolean> {
  return tauriInvoke('plugin_is_unsupported_quality_core', { message });
}

export async function isFatalMediaSourceErrorViaCore(message: string): Promise<boolean> {
  return tauriInvoke('plugin_is_fatal_media_source_error_core', { message });
}

export async function extractOnlySupportedQualityViaCore(message: string): Promise<string> {
  const result = await tauriInvoke('plugin_extract_supported_quality_core', { message });
  return String(result ?? '');
}

export async function detectLyricFormatViaCore(content: string): Promise<string> {
  const result = await tauriInvoke('plugin_detect_lyric_format_core', { content });
  return String(result ?? '');
}

export async function cleanKugouPluginUrlViaCore(raw: string): Promise<string> {
  const result = await tauriInvoke('plugin_clean_kugou_url_core', { raw });
  return String(result ?? '');
}

export async function normalizeSupportedQualitiesViaCore(
  raw: unknown,
): Promise<string[] | null> {
  let rawJson: string;
  try {
    rawJson = JSON.stringify(raw ?? null) ?? 'null';
  } catch {
    rawJson = 'null';
  }
  const out = await tauriInvoke('plugin_normalize_supported_qualities_core', { rawJson });
  const parsed = parseJsonString(String(out ?? 'null'));
  if (!Array.isArray(parsed)) return null;
  return parsed.filter((q): q is string => typeof q === 'string');
}

export async function adaptBakaMediaItemViaCore(
  sourceText: string,
  mediaItemJson: string,
  qualityKey: string,
): Promise<string> {
  return tauriInvoke('plugin_adapt_baka_media_item_core', {
    sourceText,
    mediaItemJson,
    qualityKey,
  });
}

export async function isLikelyKugouProxyUrlViaCore(url: string): Promise<boolean> {
  return tauriInvoke('plugin_is_likely_kugou_proxy_url_core', { url });
}

export async function runtimeAuthBannedUntilViaCore(
  pluginId: string,
): Promise<number | null> {
  const result = await tauriInvoke('plugin_runtime_auth_banned_until_core', { pluginId });
  return typeof result === 'number' ? result : null;
}

export async function runtimeAuthRecordFailureViaCore(
  pluginId: string,
  message: string,
): Promise<CoreAuthFailureOutcome | null> {
  return tauriInvoke('plugin_runtime_auth_record_failure_core', { pluginId, message });
}

export async function runtimeAuthRecordSuccessViaCore(pluginId: string): Promise<void> {
  return tauriInvoke('plugin_runtime_auth_record_success_core', { pluginId });
}

export async function runtimeLxNegativeSkipViaCore(
  pluginId: string,
  source: string,
  quality: string,
): Promise<boolean> {
  return tauriInvoke('plugin_runtime_lx_negative_skip_core', { pluginId, source, quality });
}

export async function runtimeLxNegativeRecordViaCore(
  pluginId: string,
  source: string,
  quality: string,
  message: string,
): Promise<boolean> {
  return tauriInvoke('plugin_runtime_lx_negative_record_core', {
    pluginId,
    source,
    quality,
    message,
  });
}

export async function runtimeLxNegativeClearViaCore(pluginId: string): Promise<void> {
  return tauriInvoke('plugin_runtime_lx_negative_clear_core', { pluginId });
}

export function getFailurePolicyViaCore(): Promise<string> {
  return tauriInvoke('plugin_failure_policy_core', {});
}

export function mergeSettingsBySectionViaCore(
  localTsJson: string,
  cloudTsJson: string,
  localPayloadJson: string,
  cloudPayloadJson: string,
  sectionKeys: string[],
): Promise<string> {
  return tauriInvoke('merge_settings_by_section_core', {
    localTsJson,
    cloudTsJson,
    localPayloadJson,
    cloudPayloadJson,
    sectionKeys,
  });
}
