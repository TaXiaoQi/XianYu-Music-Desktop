import type { LxSearchResultItem } from "./lxMusicSdk";

/** 缓存条目：完整 LX 结果，或时长探测得到的部分字段（仅补 interval） */
export type CachedLxSong = Partial<LxSearchResultItem> & Pick<LxSearchResultItem, 'source' | 'songmid'>;

const _cache = new Map<string, CachedLxSong>();
function makeKey(source: string, songmid: string): string {
    return `${source}/${songmid}`;
}
export function cacheLxSong(item: LxSearchResultItem | CachedLxSong): void {
    _cache.set(makeKey(item.source, item.songmid), item);
}
export function getCachedLxSong(
    source: string,
    songmid: string,
): CachedLxSong | null {
    return _cache.get(makeKey(source, songmid)) ?? null;
}
