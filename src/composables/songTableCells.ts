import { cloudMetaEntryFor } from '../features/playback/cloudHeadMeta';
import type { Song } from '../types';

export const isStreamSong = (song: Song) => {
  const p = song?.path ?? '';
  return p.startsWith('lx://') || p.startsWith('plugin://');
};

// 从文件名末尾取扩展名（大写）
export const extOfLocalFile = (fileName: string) => {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0 || dot === fileName.length - 1) return '';
  return fileName.slice(dot + 1).toUpperCase();
};

// 从歌曲名 / 路径里解析音频扩展名
export const extFromName = (value: string | undefined) => {
  if (!value) return '';
  const base = value.split(/[\\/]/).pop() ?? '';
  const hit = /\.([A-Za-z0-9]+)$/.exec(base);
  return hit?.[1] ?? '';
};

export const extLabelOf = (song: Song) => {
  const raw = song.format?.trim() || extFromName(song.name) || extFromName(song.path);
  return raw ? raw.replace(/^\./, '').toUpperCase() : '';
};

// 行时长：歌曲本体没有（网盘行普遍 0）时回落头部探测结果（响应式，
// 探测完成该行自动刷新——对齐移动端行组件 watch cloudHeadMetaProvider）
export const rowDuration = (song: Song): number => {
  if (song.duration > 0 || !song.path?.startsWith('cloud://')) return song.duration;
  return cloudMetaEntryFor(song.path)?.durationSecs ?? song.duration;
};

// 歌手名集合：优先使用拆分后的多歌手字段
export const artistChips = (song: Song) =>
  (Array.isArray(song.artist_names) && song.artist_names.length > 0 ? song.artist_names : [song.artist]).filter(Boolean);


// 标题列：无 title 时回退到去除扩展名的文件名
export const titleTextOf = (song: Song) => song.title || song.name.replace(/\.[^/.]+$/, '');

// 序号不足两位时补 0
export const padRowIndex = (idx: number) => (idx + 1 < 10 ? `0${idx + 1}` : idx + 1);
