import { ref } from 'vue';
import type { Song } from '../types';
import { getDownloadRecord, loadDownloadHistory } from '../services/domain/downloadHistory';
import { downloadToLocal } from './useDownloadToLocal';
import { isDownloadableOnlineSong } from '../services/domain/downloadService';
import type { useDownloadStore } from '../features/download/store';
import { extLabelOf, extOfLocalFile, isStreamSong } from './songTableCells';

interface UseSongTableDownloadsOptions {
  dlStore: ReturnType<typeof useDownloadStore>;
  /** 已下载为本地时，格式列展示真实容器格式 */
  downloadCompletedAsLocal: () => boolean;
}

/** 在线歌曲的下载状态：已保存路径/格式缓存、行内下载入口与图标悬浮文案。 */
export function useSongTableDownloads(options: UseSongTableDownloadsOptions) {
  const { dlStore, downloadCompletedAsLocal } = options;

// ==================== 在线歌曲下载状态 ====================
const savedStreamPaths = ref<Set<string>>(new Set());
const savedStreamFormats = ref<Map<string, string>>(new Map());
let savedQueryTicket = 0;

// 重新汇总已下载的在线歌曲（带请求票号防竞态）
const refreshSavedDownloads = async (rows: Song[]) => {
  const ticket = ++savedQueryTicket;
  await loadDownloadHistory();
  if (ticket !== savedQueryTicket) return;

  const saved = new Set<string>();
  const exts = new Map<string, string>();
  rows.forEach((row) => {
    if (!isStreamSong(row)) return;
    const rec = getDownloadRecord(row.path);
    if (!rec) return;
    saved.add(row.path);
    const file = rec.fileName ?? (rec as { localPath?: string }).localPath ?? '';
    const ext = extOfLocalFile(file);
    if (ext) exts.set(row.path, ext);
  });
  savedStreamPaths.value = saved;
  savedStreamFormats.value = exts;
};

const isFetchingSong = (song: Song) =>
  dlStore.isDownloading && dlStore.downloadingSongPath === song.path;

const startSongDownload = (song: Song) => {
  if (!isDownloadableOnlineSong(song)) return;
  void downloadToLocal(song);
};


// 行内格式列文案：已下载为本地时显示真实容器格式
const formatCellOf = (song: Song) => {
  if (downloadCompletedAsLocal() && savedStreamPaths.value.has(song.path)) {
    return savedStreamFormats.value.get(song.path) || extLabelOf(song);
  }
  return extLabelOf(song);
};

// 下载图标悬浮文案
const downloadingTitle = () => `下载中 ${Math.floor(dlStore.progress)}%`;
const savedTitleOf = (song: Song) => `已下载：${song.title || song.name}`;
const fetchTitleOf = (song: Song) => `下载：${song.title || song.name}`;

  // 数据源重置/追加时清空下载标记缓存（对齐原行 watch 中的重置行为）
  const resetSavedDownloads = () => {
    savedStreamPaths.value = new Set();
    savedStreamFormats.value = new Map();
  };

  return {
    savedStreamPaths,
    savedStreamFormats,
    isFetchingSong,
    startSongDownload,
    refreshSavedDownloads,
    formatCellOf,
    downloadingTitle,
    savedTitleOf,
    fetchTitleOf,
    resetSavedDownloads,
  };
}
