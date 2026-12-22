// 歌曲聚合键工具（纯函数，下沉到 utils 供 onlineDetail / library 等共同使用）。
import type { Song } from '../types';

/** 专辑聚合键：优先 song.album_key，缺失时按「专辑::艺人」拼接 */
export function getSongAlbumKey(song: Song): string {
  if (song.album_key) {
    return song.album_key;
  }
  const albumPart = song.album || 'Unknown';
  const performerPart = song.album_artist || song.artist || 'Unknown';
  return `${albumPart}::${performerPart}`;
}

export function matchesAlbumKey(song: Song, albumKey: string): boolean {
  return getSongAlbumKey(song) === albumKey;
}
