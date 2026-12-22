// 在线详情上下文类型（纯类型，从 features/onlineDetail/store.ts 下沉到 types 层，
// 供 collections / storage 等下层类型引用，避免 storage 反向 type-import feature）。
import type { PluginSource } from './index';
import type { PluginRawItem } from './pluginRawData';
import type { SyncSongPayload } from './sync';

export type OnlineDetailType = 'artist' | 'album' | 'playlist' | 'user';

export interface OnlineDetailRawData extends PluginRawItem {
  AlbumID?: string | number | null;
  artistDesc?: string;
  artist_intro?: string;
  intro?: string;
  briefDesc?: string;
  ciyuanxi_id?: string;
  username?: string;
  userPlaylistSongs?: SyncSongPayload[];
}

export interface OnlineDetailContext {
  type: OnlineDetailType;
  title: string;
  subtitle: string;
  coverUrl: string;
  description?: string;
  pluginSource?: PluginSource;
  rawData?: OnlineDetailRawData;
  platformId?: string;
  engineType?: 'musicfree' | 'lx';
  lxSourceId?: string;
  origin?: 'toplist';
}
