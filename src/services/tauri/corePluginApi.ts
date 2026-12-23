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
