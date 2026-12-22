// 同步删除范围（从 SyncDeleteScopeModal.vue 抽出的纯类型，供 composables 与组件共享）
export type SyncDeleteScope = 'local' | 'all' | 'cloud';

import type { Song } from './index';

export type SyncSongType = 'local' | 'online';

export interface SyncSongPayload extends Song {
  syncType?: SyncSongType;
  song_hash?: string;
  /** 第三方同步附加的音乐信息 / 封面 / 来源（云端加密字段，原样透传） */
  musicInfo?: Record<string, unknown>;
  coverUrl?: string;
  source?: string;
}
