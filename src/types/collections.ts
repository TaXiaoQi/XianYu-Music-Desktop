// 收藏合集类型（纯类型，从 features/collections/store.ts 下沉到 types 层，
// 供 services/storage/playerStorage 等下层模块引用，消除 storage → feature 的 type-only 依赖）。
import type { OnlineDetailContext } from './onlineDetail';

export interface FavoriteCollectionEntry {
  key: string;
  type: 'playlist' | 'album';
  title: string;
  subtitle: string;
  coverUrl: string;
  favoritedAt: number;
  onlineContext?: OnlineDetailContext | null;
  localPlaylistId?: string;
}
