import {
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { lxSearchViaCore, type CoreLxSearchItem } from '../tauri/coreMusicApi';
import {
  searchKg,
  searchKw,
  searchMg,
  searchQs,
  searchTx,
  searchWy,
  txBatchTrackIntervalBuiltin,
  txSearchAlbumsRawBuiltin,
} from './lxSearchPlatform';
import type { LxSourceId } from './lxMusicSdkTypes';

// ==================== Core 优先层（lx_search 单点） ====================
//
// Core music/lx_search 为全链路实现（网络抓取 + 解析 + 进程内缓存），
// 命令 lx_search_core。页语义差异：Core 以 limit 总量拉取（首页聚合，
// 无 page 参数），TS 各平台为 offset/page 分页——故仅在 page === 1 时
// 走 Core（limit 直接对齐），page > 1 保持 TS 抓取编排。
// 映射差异（以 Core 为准，见行为差异表）：
// - Core 不返回 total → allPage 由已取条数估算；
// - Core 条目无 singerAvatars / singerIds（wy 歌手头像缺失）；
// - tx 的桌面版请求兜底 / 专辑批量时长（txSearchAlbumsRaw /
//   txBatchTrackInterval）Core 未覆盖，保持 TS。

const str = (v: unknown): string => (v == null ? '' : String(v));

/** Core LxSearchItem（snake_case）→ TS LxSearchResultItem（camelCase）。 */
function coreItemToSearchItem(item: CoreLxSearchItem, source: LxSourceId): LxSearchResultItem {
  const types = (Array.isArray(item.types) ? item.types : [])
    .map((t) => ({ type: str(t?.type), size: t?.size ?? null, hash: t?.hash ?? undefined }))
    .filter((t) => t.type);
  const _types: LxSearchResultItem['_types'] = {};
  for (const t of types) _types[t.type] = { size: t.size };
  if (item.lx_types && typeof item.lx_types === 'object') {
    for (const [key, value] of Object.entries(item.lx_types)) {
      if (!_types[key]) _types[key] = { size: value?.size ?? null, hash: value?.hash };
    }
  }
  return {
    name: str(item.name),
    singer: str(item.singer),
    albumName: str(item.album_name),
    albumId: (item.album_id ?? '') as LxSearchResultItem['albumId'],
    songmid: str(item.songmid),
    source,
    interval: str(item.interval) || '00:00',
    img: item.img ?? null,
    hash: item.hash ?? undefined,
    strMediaMid: item.str_media_mid ?? undefined,
    songId: (item.song_id ?? undefined) as LxSearchResultItem['songId'],
    albumMid: item.album_mid ?? undefined,
    copyrightId: item.copyright_id ?? undefined,
    types,
    _types,
  };
}

async function lxSearchViaCoreFirst(
  source: LxSourceId,
  keyword: string,
  limit: number,
): Promise<LxSearchResult | null> {
  const items = await lxSearchViaCore(source, keyword, limit);
  if (items === null) return null;
  const list = items
    .map((it) => coreItemToSearchItem(it, source))
    .filter((it) => it.songmid && it.name);
  // Core 不返回 total：allPage 按已取条数估算（首页聚合语义，不阻塞加载更多）
  return {
    list,
    allPage: Math.max(1, Math.ceil(list.length / limit)),
    limit,
    total: list.length,
    source,
  };
}

export async function lxSearch(source: LxSourceId, keyword: string, page = 1, limit?: number): Promise<LxSearchResult> {
  const actualLimit = limit ?? (source === 'tx' ? 50 : source === 'mg' ? 20 : 30);
  if (page === 1) {
    try {
      const core = await lxSearchViaCoreFirst(source, keyword, actualLimit);
      if (core) return core;
    } catch {
      // Core 不可用 → 回退 TS 抓取编排
    }
  }
  const searchFnMap: Record<string, (str: string, page: number, limit: number) => Promise<LxSearchResult>> = {
    kw: searchKw,
    kg: searchKg,
    tx: searchTx,
    wy: searchWy,
    mg: searchMg,
    qs: searchQs,
  };
  const fn = searchFnMap[source];
  if (!fn) throw new Error(`Unknown LX source: ${source}`);
  return fn(keyword, page, actualLimit);
}

export async function txSearchAlbumsRaw(
  keyword: string,
  page = 1,
  limit = 30,
): Promise<Array<Record<string, unknown>>> {
  return txSearchAlbumsRawBuiltin(keyword, page, limit);
}

export async function txBatchTrackInterval(
  songIds: Array<string | number>,
): Promise<Map<string, number>> {
  const result = await txBatchTrackIntervalBuiltin(songIds);
  if (result instanceof Map) return result;
  if (result && typeof result === 'object') {
    return new Map(Object.entries(result as Record<string, number>));
  }
  return new Map();
}
