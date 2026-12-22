import type { Ref } from 'vue';
import type { PluginSearchResult, PluginSource } from '../../types';
import { pluginGetCover } from '../../services/domain/pluginEngine';
import { ensureLxPluginInstance, lxPluginGetPic } from '../../services/domain/lxPluginEngine';
import { lxGetPic, type LxSearchResultItem } from '../../services/domain/lxMusicSdk';
import {
  fetchWyTrackMetaByIds,
  fetchQqTrackMetaByIds,
  fetchKwTrackMetaByIds,
  fetchKgTrackMetaByIds,
  type WyTrackMetaPatch,
} from '../../services/domain/playlistImport';
import { extractMfSongId } from './songMappers';
import type { OnlineDetailSongRow } from '../../stores/onlineDetailRows';
import type { OnlineDetailRawData } from '../../stores/onlineDetail';

interface OnlineDetailContextLike {
  type: string;
  pluginSource?: PluginSource;
  rawData?: OnlineDetailRawData;
  lxSourceId?: string;
  engineType?: 'musicfree' | 'lx';
}

interface UseOnlineDetailCoverBackfillOptions {
  songs: Ref<OnlineDetailSongRow[]>;
  getCtx: () => OnlineDetailContextLike | null;
}

/**
 * 在线详情封面/元数据兜底：MF 封面并发兜底、平台曲目元数据回填、LX 封面回填。
 * 版本号令牌在容器切换时由 cancelCoverFetches 统一作废。
 */
export function useOnlineDetailCoverBackfill(options: UseOnlineDetailCoverBackfillOptions) {
  const { songs, getCtx } = options;

  let mfCoverFetchVersion = 0;
  const MF_COVER_CONCURRENCY = 3;

  async function fetchMissingMfCovers(afterBatch?: Promise<void>) {
    const c = getCtx();
    if (!c) return;
    const pluginSource = c.pluginSource;
    if (!pluginSource) return;
    const version = ++mfCoverFetchVersion;

    if (afterBatch) {
      try { await afterBatch; } catch { /* 忽略，继续逐首兜底 */ }
      if (version !== mfCoverFetchVersion) return;
    }

    const pending: { index: number; item: PluginSearchResult }[] = [];
    songs.value.forEach((row, index) => {
      const item = row as PluginSearchResult;
      if ((!item.coverUrl || !item.duration) && item.rawData) {
        pending.push({ index, item });
      }
    });
    if (pending.length === 0) return;

    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const { index, item } = pending[cursor++];
        if (version !== mfCoverFetchVersion) return;
        try {
          const cover = await pluginGetCover(pluginSource, item);
          if (version !== mfCoverFetchVersion) return;
          const current = songs.value[index] as PluginSearchResult | undefined;
          if (!current) continue;
          const patch: Partial<PluginSearchResult> = {};
          if (cover) {
            patch.coverUrl = String(cover).replace(/^http:\/\//i, 'https://');
          }
          if (item.duration && !current.duration) patch.duration = item.duration;
          if (Object.keys(patch).length > 0) {
            songs.value[index] = { ...current, ...patch } as OnlineDetailSongRow;
          }
        } catch { /* ignore */ }
      }
    };

    const workers = Array.from({ length: Math.min(MF_COVER_CONCURRENCY, pending.length) }, () => worker());
    void Promise.all(workers);
  }

  let mfMetaFetchVersion = 0;

  async function backfillMfTrackMeta(onBatchReady?: () => void) {
    const c = getCtx();
    const pluginSource = c?.pluginSource;
    if (!c || !pluginSource) { onBatchReady?.(); return; }
    const sources = pluginSource.sources || [];
    const name = pluginSource.name || '';
    const isNetease = sources.includes('wy') || /网易云|netease/i.test(name);
    const isQQ = sources.includes('tx') || /qq|企鹅/i.test(name);
    const isKuwo = sources.includes('kw') || /酷我|kuwo/i.test(name);
    const isKugou = sources.includes('kg') || /酷狗|kugou/i.test(name);
    if (!isNetease && !isQQ && !isKuwo && !isKugou) { onBatchReady?.(); return; }

    const version = ++mfMetaFetchVersion;
    const idOk = (id: string) => {
      if (isQQ) return /^[0-9A-Za-z]{6,32}$/.test(id);
      if (isKugou) return /^[0-9A-Fa-f]{32}$/.test(id) || /^\d+$/.test(id);
      return /^\d+$/.test(id);
    };
    const pending = songs.value
      .map((row) => ({ s: row as PluginSearchResult, id: extractMfSongId(row as PluginSearchResult, isQQ, isKugou) }))
      .filter(({ s, id }) => (!s.coverUrl || !s.duration) && idOk(id));
    if (pending.length === 0) { onBatchReady?.(); return; }

    const kgAlbumId = c.type === 'album' && c.rawData
      ? String(c.rawData.albumId ?? c.rawData.albumid ?? c.rawData.AlbumID ?? c.rawData.id ?? '')
      : '';

    const applyPatches = (map: ReadonlyMap<string, WyTrackMetaPatch>) => {
      if (map.size === 0 || version !== mfMetaFetchVersion) return;
      songs.value = songs.value.map((row) => {
        const s = row as PluginSearchResult;
        const patch = map.get(extractMfSongId(s, isQQ, isKugou));
        if (!patch) return row;
        const upd: Partial<PluginSearchResult> = {};
        if (!s.coverUrl && patch.coverUrl) upd.coverUrl = patch.coverUrl.replace(/^http:\/\//i, 'https://');
        if (!s.duration && patch.durationMs) upd.duration = patch.durationMs;
        return Object.keys(upd).length > 0 ? { ...s, ...upd } : row;
      });
    };

    try {
      const patches = isNetease
        ? await fetchWyTrackMetaByIds(pending.map(item => item.id))
        : isQQ
          ? await fetchQqTrackMetaByIds(pending.map(item => item.id))
          : isKugou
            ? await fetchKgTrackMetaByIds(
                pending.map(item => ({ id: item.id, title: item.s.title, artist: item.s.artist })),
                kgAlbumId,
              )
            : await fetchKwTrackMetaByIds(
                pending.map(item => ({ id: item.id, title: item.s.title, artist: item.s.artist })),
                {
                  sheetId: c.type === 'playlist' ? String(c.rawData?.id ?? '') : '',
                  artistId: c.type === 'artist' ? String(c.rawData?.id ?? '') : '',
                  onPatches: (m) => {
                    applyPatches(m);
                    onBatchReady?.();
                  },
                },
              );

      applyPatches(patches);
    } finally {
      onBatchReady?.();
    }
  }

  let lxCoverFetchVersion = 0;
  const LX_COVER_CONCURRENCY = 3;

  async function fetchMissingLxCovers() {
    if (!getCtx()) return;
    const version = ++lxCoverFetchVersion;

    const pending: { index: number; item: LxSearchResultItem }[] = [];
    songs.value.forEach((row, index) => {
      const item = row as LxSearchResultItem;
      if (!item.img) pending.push({ index, item });
    });
    if (pending.length === 0) return;

    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const { index, item } = pending[cursor++];
        if (version !== lxCoverFetchVersion) return;
        try {
          const context = getCtx();
          let cover: string | null = null;
          if (context?.engineType === 'lx' && context.pluginSource && context.lxSourceId) {
            await ensureLxPluginInstance(context.pluginSource);
            cover = await lxPluginGetPic(context.pluginSource, context.lxSourceId, item);
          }
          if (!cover) cover = await lxGetPic(item);
          if (version !== lxCoverFetchVersion) return;
          if (cover && songs.value[index]) {
            songs.value[index] = { ...(songs.value[index] as LxSearchResultItem), img: cover };
          }
        } catch { /* ignore */ }
      }
    };

    const workers = Array.from({ length: Math.min(LX_COVER_CONCURRENCY, pending.length) }, () => worker());
    void Promise.all(workers);
  }

  const cancelCoverFetches = () => {
    mfCoverFetchVersion += 1;
    lxCoverFetchVersion += 1;
    mfMetaFetchVersion += 1;
  };

  return {
    fetchMissingMfCovers,
    backfillMfTrackMeta,
    fetchMissingLxCovers,
    cancelCoverFetches,
  };
}
