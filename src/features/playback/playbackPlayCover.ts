import type { Ref } from 'vue';
import type { Song } from '../../types';
import { playbackApi } from '../../services/tauri/playbackApi';
import { getDisplayCoverUrl, resolveLocalCoverDataUrl } from '../../services/domain/coverProxy';
import { getSmtcTitle } from './playbackPlaySongSupport';
import { lookupCloudMeta } from './cloudHeadMeta';
import type { useCoverCache } from '../../composables/useCoverCache';

export interface PlaybackPlayCoverOptions {
  coverCache: ReturnType<typeof useCoverCache>;
  currentCover: Ref<string>;
  currentCoverPath: Ref<string>;
  currentCoverFull: Ref<string>;
  isDetailVisible: () => boolean;
  /** 详情页全尺寸封面预热用的缩略图路径推断 */
  getLikelyThumbnailPaths: (song: Song) => string[];
}

export interface PlayCoverLoadResult {
  /** 封面查询路径（cue 载体优先） */
  coverLookupPath: string;
  cachedCover: string;
  cachedCoverPath: string;
  immediateCover: string;
  currentThumbnailLoad: Promise<[string | undefined, string | undefined]>;
}

/**
 * 起播封面装配：立即封面回填、cloud 元数据兜底、缩略图异步加载与详情页全尺寸封面预热。
 * 缩略图 promise 返回给调用方，在起播成功后用于回填展示封面与媒体信息。
 */
export function createPlaybackPlayCover(options: PlaybackPlayCoverOptions) {
  const {
    coverCache,
    currentCover,
    currentCoverPath,
    currentCoverFull,
    isDetailVisible,
    getLikelyThumbnailPaths,
  } = options;
  const {
    loadCover,
    loadCoverPath,
    primeCoverPath,
    loadFullCover,
    peekCoverUrl,
    peekCoverPath,
    getFullCoverUrl,
    preloadPriorityCovers,
    preloadFullCovers,
  } = coverCache;

  const isLocalFilePath = (p: string | undefined | null): p is string =>
    !!p && /^[A-Za-z]:[\\/]/.test(p);

  const beginCoverLoad = (
    song: Song,
    requestId: number,
    isStale: (rid: number) => boolean,
    retainedFullCoverPaths: string[],
  ): PlayCoverLoadResult => {
    const coverLookupPath = song.cue_source_path || song.path;
    const isLxSong = coverLookupPath.startsWith('lx://');
    const cachedCover = peekCoverUrl(coverLookupPath);
    const cachedCoverPath = peekCoverPath(coverLookupPath) || song.cover_thumb_path || '';
    const persistedCover = isLxSong
      ? (song.cover_thumb_path || '')
      : primeCoverPath(coverLookupPath, song.cover_thumb_path);
    const cachedFullCover = getFullCoverUrl(coverLookupPath);
    const immediateCover = cachedCover || persistedCover;
    let displayCover = '';
    // 索引封面已回填标记：loadCover 对 cloud:// 走 ensure_cached_path（下载
    // 音频再提封面），慢路径失败返回空时不得清掉索引回填的封面（2026-10
    // 百度播放实测：列表封面正常、播放页被空结果分支清成占位图）。
    let cloudCoverApplied = false;
    // data URL 兜底（移动端 Image.file 的桌面等价物）：asset 协议对共享
    // 数据目录的封面渲染不稳定（2026-10 起播实测：URL 合法、asset 作用域
    // 已放行、控制台无报错却仍不渲染），播放页封面改由 rust 读字节内联，
    // 绕开 asset/CSP/file:// 三层约束。
    const applyCoverDataUrl = (rawPath: string) => {
      void resolveLocalCoverDataUrl(rawPath).then((dataUrl) => {
        if (!dataUrl) return;
        if (isStale(requestId)) return;
        currentCover.value = dataUrl;
        currentCoverFull.value = dataUrl;
      });
    };
    if (isLocalFilePath(song.cover_thumb_path)) {
      applyCoverDataUrl(song.cover_thumb_path);
    }
    if (immediateCover) {
      displayCover = getDisplayCoverUrl(immediateCover, (dataUrl) => {
        if (isStale(requestId)) return;
        currentCover.value = dataUrl;
        currentCoverFull.value = dataUrl;
      });
      currentCover.value = displayCover;
      currentCoverPath.value = coverLookupPath;
      // asset/本地形态的索引封面同步转 data URL，防止后到覆盖丢失渲染
      applyCoverDataUrl(immediateCover);
    }
    currentCoverFull.value = cachedFullCover || displayCover || immediateCover || '';
    if (!immediateCover && coverLookupPath.startsWith('cloud://')) {
      // 网盘曲目实例未带回填字段时，查持久化元数据索引兜底起播封面
      void lookupCloudMeta(coverLookupPath).then((meta) => {
        if (!meta?.coverPath) return;
        if (isStale(requestId)) return;
        song.cover_thumb_path = meta.coverPath;
        const cloudDisplay = getDisplayCoverUrl(meta.coverPath);
        currentCover.value = cloudDisplay;
        currentCoverFull.value = cloudDisplay;
        currentCoverPath.value = coverLookupPath;
        cloudCoverApplied = true;
        if (isLocalFilePath(meta.coverPath)) {
          applyCoverDataUrl(meta.coverPath);
        }
      });
    }
    preloadPriorityCovers(getLikelyThumbnailPaths(song));
    const currentThumbnailLoad = isLxSong
      ? Promise.resolve([immediateCover || '', cachedCoverPath] as [string, string])
      : Promise.all([loadCover(coverLookupPath), loadCoverPath(coverLookupPath)]);
    void currentThumbnailLoad
      .then(([cover]) => {
        if (isStale(requestId)) {
          return;
        }

        const normalizedCover = cover || '';
        if (normalizedCover) {
          currentCover.value = getDisplayCoverUrl(normalizedCover);
          currentCoverPath.value = song.path;
          // asset/本地形态同步转 data URL：本分支常后于起播 data URL 到达，
          // 不转换会把已渲染的 data URL 覆盖回不渲染的 asset URL
          applyCoverDataUrl(normalizedCover);
        } else if (!immediateCover && !cloudCoverApplied) {
          currentCover.value = '';
          currentCoverPath.value = '';
        }
        if (!currentCoverFull.value) {
          currentCoverFull.value = getDisplayCoverUrl(normalizedCover) || '';
          applyCoverDataUrl(normalizedCover);
        }
      })
      .catch(() => {
        if (isStale(requestId) || immediateCover) {
          return;
        }
        currentCover.value = '';
        currentCoverPath.value = '';
      });
    if (isDetailVisible() && !cachedFullCover) {
      void loadFullCover(song.path)
        .then((fullCoverUrl) => {
          if (isStale(requestId) || !fullCoverUrl) {
            return;
          }

          currentCoverFull.value = fullCoverUrl;
          applyCoverDataUrl(fullCoverUrl);
        })
        .catch(() => {});
    }
    if (retainedFullCoverPaths.length > 1) {
      preloadFullCovers(retainedFullCoverPaths.filter(path => path !== song.path));
    }
    return {
      coverLookupPath,
      cachedCover,
      cachedCoverPath,
      immediateCover,
      currentThumbnailLoad,
    };
  };

  /** 在线解析带回封面缩略图路径时，立即应用到播放页（含 data URL 兜底转换） */
  const applyResolvedCoverThumb = (
    song: Song,
    requestId: number,
    isStale: (rid: number) => boolean,
    coverThumbPath: string,
  ) => {
    const displayCover = getDisplayCoverUrl(coverThumbPath, (dataUrl) => {
      if (isStale(requestId)) return;
      currentCover.value = dataUrl;
      currentCoverFull.value = dataUrl;
    });
    currentCover.value = displayCover;
    currentCoverPath.value = song.path;
    currentCoverFull.value = displayCover;
    void resolveLocalCoverDataUrl(coverThumbPath).then((dataUrl) => {
      if (!dataUrl) return;
      if (isStale(requestId)) return;
      currentCover.value = dataUrl;
      currentCoverFull.value = dataUrl;
    });
  };

  /** 起播成功后的缩略图收尾：回填展示封面并在 Rust 侧更新媒体信息（SMTC） */
  const attachThumbnailMetadata = (
    song: Song,
    currentThumbnailLoad: Promise<[string | undefined, string | undefined]>,
    requestId: number,
    isStale: (rid: number) => boolean,
    isPlayingNow: () => boolean,
    immediateCover: string,
  ) => {
    return currentThumbnailLoad
      .then(async ([cover, coverPath]) => {
        if (isStale(requestId)) {
          return;
        }
        await applyThumbnailSettled(song, [cover, coverPath], requestId, isStale, isPlayingNow, immediateCover);
      })
      .catch(() => {});
  };

  const applyThumbnailSettled = (
    song: Song,
    [cover, coverPath]: [string | undefined, string | undefined],
    requestId: number,
    isStale: (rid: number) => boolean,
    isPlayingNow: () => boolean,
    immediateCover: string,
  ) => {
    const normalizedCover = cover || '';
    const normalizedCoverPath = coverPath || '';
    if (normalizedCover) {
      currentCover.value = getDisplayCoverUrl(normalizedCover);
      void resolveLocalCoverDataUrl(normalizedCover).then((dataUrl) => {
        if (!dataUrl) return;
        if (isStale(requestId)) return;
        currentCover.value = dataUrl;
      });
    } else if (!immediateCover) {
      currentCover.value = '';
    }
    if (!currentCoverFull.value) {
      currentCoverFull.value = getDisplayCoverUrl(normalizedCover) || '';
      void resolveLocalCoverDataUrl(normalizedCover).then((dataUrl) => {
        if (!dataUrl || currentCoverFull.value) return;
        if (isStale(requestId)) return;
        currentCoverFull.value = dataUrl;
      });
    }

    return playbackApi.updatePlaybackMetadata({
      title: getSmtcTitle(song),
      artist: song.artist || 'Unknown Artist',
      album: song.album || 'Unknown Album',
      cover: normalizedCoverPath,
      duration: Math.floor(song.duration),
      isPlaying: isPlayingNow(),
    }).catch(() => {});
  };

  return {
    beginCoverLoad,
    applyResolvedCoverThumb,
    attachThumbnailMetadata,
  };
}

export type PlaybackPlayCover = ReturnType<typeof createPlaybackPlayCover>;
