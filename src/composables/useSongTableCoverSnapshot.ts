import { reactive, watch } from 'vue';

const SNAPSHOT_MAX_PATHS = 72;     // 封面快照最多记录多少条路径
import type { Song } from '../types';
import { getDisplayCoverUrl, tryProxyImage } from '../services/domain/coverProxy';
import { cloudMetaEntryFor } from '../features/playback/cloudHeadMeta';
import { asRawRecord } from '../services/domain/pluginRawData';
import { songTableViewportCoverSnapshotCache } from '../caches/imageCaches';
import { cloudMetaMap } from '../features/playback/cloudHeadMeta';
import type { useCoverCache } from './useCoverCache';
import type { useSongDetailCache } from './useSongDetailCache';
import type { useSettings } from '../features/settings/useSettings';

interface UseSongTableCoverSnapshotOptions {
  coverCache: ReturnType<typeof useCoverCache>;
  appPrefs: ReturnType<typeof useSettings>['settings'];
  songReasons: () => Map<string, string> | undefined;
  loadSongDetail: ReturnType<typeof useSongDetailCache>['loadSongDetail'];
  rowsForRender: () => Song[];
  scrollMemoryKey: () => string;
  scrollHost: () => HTMLElement | null;
}

/**
 * 表格行封面 / 评论 / 推荐理由：视口封面同步与快照缓存、评论懒加载预取。
 */
export function useSongTableCoverSnapshot(options: UseSongTableCoverSnapshotOptions) {
  const {
    coverCache,
    appPrefs,
    songReasons,
    loadSongDetail,
    rowsForRender,
    scrollMemoryKey,
    scrollHost,
  } = options;
  const {
    coverCache: coverMap,
    touchCoverPaths,
    loadCover,
    primeCoverPath,
    preloadPriorityCovers,
  } = coverCache;

const coverUrlMap = reactive(new Map<string, string>());
const commentMemo = reactive(new Map<string, string>());
const pendingCommentPaths = new Set<string>();
let activeCoverPaths = new Set<string>();

// ==================== 封面 / 评论 / 推荐理由 ====================
const coverUrlFor = (path: string | undefined) => {
  if (!path) {
    return '';
  }
  const raw = coverUrlMap.get(path) ?? coverMap.get(path) ?? '';
  if (!raw) {
    return '';
  }
  return getDisplayCoverUrl(raw, (dataUrl) => {
    coverUrlMap.set(path, dataUrl);
  });
};

// 在线封面直链被防盗链拦截时（WebView2 默认携带 tauri.localhost Referer），
// 降级走 Rust 图片代理重试，与 OnlineSongList 的处理保持一致
const handleCoverError = (e: Event) => {
  const img = e.target as HTMLImageElement;
  const src = img.src;
  if (!src || src.startsWith('data:')) return;
  const host = img.closest('[data-cover-path]') as HTMLElement | null;
  const path = host?.dataset.coverPath;
  void tryProxyImage(src).then((dataUrl) => {
    if (dataUrl && path) {
      coverUrlMap.set(path, dataUrl);
    }
  });
};

const commentOf = (song: Song) =>
  song.comment?.trim() || commentMemo.get(song.path)?.trim() || '';

const showsComment = (song: Song) =>
  appPrefs.value.showSongComments && commentOf(song).length > 0;

const reasonOf = (song: Song) => songReasons()?.get(song.path)?.trim() || '';

// 预取视口内歌曲的详情评论
const prefetchComments = (rows: Song[]) => {
  if (!appPrefs.value.showSongComments) {
    return;
  }
  rows.forEach((song) => {
    const p = song.path;
    if (!p || song.comment?.trim() || commentMemo.has(p) || pendingCommentPaths.has(p)) {
      return;
    }
    pendingCommentPaths.add(p);
    void loadSongDetail(p)
      .then((detail) => {
        commentMemo.set(p, detail?.comment?.trim() ?? '');
      })
      .catch(() => {
        commentMemo.set(p, '');
      })
      .finally(() => {
        pendingCommentPaths.delete(p);
      });
  });
};

// 重放已缓存的视口封面快照
const replayCoverSnapshot = (key = scrollMemoryKey()) => {
  if (!key) {
    return;
  }
  const snap = songTableViewportCoverSnapshotCache.get(key);
  if (!snap || snap.length === 0) {
    return;
  }
  preloadPriorityCovers(snap);
};

// 同步可见行的封面地址（缓存 → 持久化 → 异步加载）
const applyCoverUrls = (rows: Song[]) => {
  const live = new Set(rows.map(song => song.path).filter(Boolean));
  activeCoverPaths = live;

  Array.from(coverUrlMap.keys()).forEach((p) => {
    if (!live.has(p)) {
      coverUrlMap.delete(p);
    }
  });

  touchCoverPaths(Array.from(live));

  rows.forEach((song) => {
    const p = song.path;
    if (!p) {
      return;
    }
    const hit = coverMap.get(p);
    if (hit) {
      coverUrlMap.set(p, hit);
      return;
    }
    const rawCoverUrl = asRawRecord(song)?.coverUrl;
    const seeded = primeCoverPath(
      p,
      song.cover_thumb_path
        || cloudMetaEntryFor(p)?.coverPath
        || (typeof rawCoverUrl === 'string' ? rawCoverUrl : undefined),
    );
    if (seeded) {
      coverUrlMap.set(p, seeded);
      return;
    }
    void loadCover(p).then((url) => {
      if (!url || !activeCoverPaths.has(p)) {
        return;
      }
      coverUrlMap.set(p, url);
    });
  });
};

const warmViewportCovers = () => {
  applyCoverUrls(rowsForRender());
  preloadPriorityCovers(rowsForRender().map(song => song.path));
};

// 记录当前视口（含上下缓冲一屏）内的封面路径快照
const stashCoverSnapshot = (key = scrollMemoryKey()) => {
  const host = scrollHost();
  if (!key || !host) {
    return;
  }
  const box = host.getBoundingClientRect();
  const pad = host.clientHeight;
  const topEdge = box.top - pad;
  const bottomEdge = box.bottom + pad;
  const picked: string[] = [];
  const seen = new Set<string>();

  host.querySelectorAll<HTMLElement>('[data-cover-path]').forEach((el) => {
    if (picked.length >= SNAPSHOT_MAX_PATHS) {
      return;
    }
    const p = el.dataset.coverPath;
    if (!p || seen.has(p)) {
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.bottom < topEdge || rect.top > bottomEdge) {
      return;
    }
    if (!coverUrlMap.get(p) && !coverMap.get(p)) {
      return;
    }
    seen.add(p);
    picked.push(p);
  });

  if (picked.length > 0) {
    songTableViewportCoverSnapshotCache.set(key, picked);
    return;
  }
  songTableViewportCoverSnapshotCache.delete(key);
};

  // 探测结果落表后补种可见行封面（行时长由模板响应式自动刷新）
  watch(cloudMetaMap, () => {
    applyCoverUrls(rowsForRender());
  });

  // 打开评论展示开关时补拉一次
  watch(
    () => appPrefs.value.showSongComments,
    (enabled) => {
      if (enabled) {
        prefetchComments(rowsForRender());
      }
    },
  );

  // 记忆键切换：存旧快照、取新快照
  watch(
    scrollMemoryKey,
    (newKey, oldKey) => {
      if (oldKey && oldKey !== newKey) {
        stashCoverSnapshot(oldKey);
      }
      replayCoverSnapshot(newKey);
    },
    { immediate: true },
  );

  const clearCoverState = () => {
    coverUrlMap.clear();
    commentMemo.clear();
    pendingCommentPaths.clear();
    activeCoverPaths = new Set<string>();
  };

  return {
    coverUrlMap,
    commentMemo,
    coverUrlFor,
    handleCoverError,
    commentOf,
    showsComment,
    reasonOf,
    prefetchComments,
    replayCoverSnapshot,
    applyCoverUrls,
    warmViewportCovers,
    stashCoverSnapshot,
    clearCoverState,
  };
}
