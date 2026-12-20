import type { Song } from '../../types';
import type { PluginSearchResult } from '../../types';
import type { PluginAlbumResult } from '../../services/domain/pluginEngine';
import type { LxSearchResultItem, LxAlbumSearchResult } from '../../services/domain/lxMusicSdk';
import type { SyncSongPayload } from '../../services/domain/playlistSyncTypes';

/** 在线详情页的原始行数据：MF/LX 引擎结果或（用户歌单/同步）Song */
export type OnlineDetailSongRow = PluginSearchResult | LxSearchResultItem | Song;

/** 专辑网格行：LX 或 MF 引擎的专辑结果 */
export type OnlineDetailAlbumRow = LxAlbumSearchResult | PluginAlbumResult;

/** 专辑/歌单网格条目（模板渲染用，兼容两种来源的字段） */
export interface OnlineDetailGridItem {
  id: string;
  name: string;
  artist?: string;
  count?: number;
  cover?: string;
  coverUrl?: string;
  platform?: string;
  platformId?: string;
  songCount?: number;
  rawData?: unknown;
  pluginId?: string;
}

/** 用户主页的网盘歌单快照行 */
export interface UserPlaylistSnapshot {
  id: string;
  name: string;
  cloudCoverUrl?: string;
  songs?: SyncSongPayload[];
}
