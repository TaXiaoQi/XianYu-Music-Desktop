// Core 下沉接入（XianYu-Music-Core music/quality 与 music/playlist_link）
// 的前端统一调用层。四个命令的 Rust 实现在 src-tauri/src/music/core_bridge.rs，
// 单点逻辑在 Core 仓库（commit 3860a42 下沉的 quality / playlist_link 模块）。
//
// TS 侧原实现（types/index.ts 的音质映射、playlistImportBase.parseLink 的
// 链接正则）保留为 fallback：宿主不可用或调用失败时回退，行为不变。
import { tauriInvoke } from './invoke';
import type { ParsedLink } from '../domain/playlistImportBase';

/** 音质键规范化（Core 别名表）。失败/未识别返回 null。 */
export function normalizeQualityKeyViaCore(raw: string): Promise<string | null> {
  return tauriInvoke('normalize_quality_key', { raw });
}

/** 插件原生音质尝试序列。policy: lower / higher / pause。 */
export function qualityCandidatesViaCore(
  preferred: string,
  policy: 'lower' | 'higher' | 'pause',
  declaredKeys: string[],
): Promise<string[]> {
  return tauriInvoke('quality_candidates', { preferred, policy, declaredKeys });
}

/** Baka 插件 legacy 音质降级映射。未知键返回 null。 */
export function bakaToMfQualityViaCore(q: string): Promise<string | null> {
  return tauriInvoke('baka_to_mf_quality', { q });
}

/** 歌单分享链接规范化（提取纯歌单 ID）。None 表示未提取到 ID。 */
export function normalizeSheetLinkKeywordViaCore(
  input: string,
): Promise<{ platform: string; id: string } | null> {
  return tauriInvoke('normalize_sheet_link_keyword', { input });
}

// Core SheetPlatform → 桌面端 parseLink 的平台键（wy/tx/kw/kg）。
// qishui / douyin / unknown / pure_id 桌面端无对应内置兜底链，保持 null。
const CORE_PLATFORM_TO_SOURCE: Record<string, 'wy' | 'tx' | 'kw' | 'kg'> = {
  netease: 'wy',
  qq: 'tx',
  kuwo: 'kw',
  kugou: 'kg',
};

/**
 * parseLink 的 Core 优先版本：先调 Tauri command（Core 单点正则），
 * 失败或未识别（含酷狗 gcid 等桌面端特有条目，Core 未覆盖）时
 * 回退 TS 实现，行为不变。
 */
export async function parseLinkViaCore(input: string): Promise<ParsedLink | null> {
  try {
    const normalized = await normalizeSheetLinkKeywordViaCore(input);
    if (normalized) {
      const source = CORE_PLATFORM_TO_SOURCE[normalized.platform];
      if (source) return { source, playlistId: normalized.id };
    }
  } catch { /* 宿主不可用 → 回退 TS 实现 */ }
  const { parseLink } = await import('../domain/playlistImportBase');
  return parseLink(input);
}
