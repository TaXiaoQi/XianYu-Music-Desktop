
import type { PluginSearchResult } from '../../types';
import type { LxSearchResultItem } from './lxMusicSdkBase';

type RecommendStrategyType = 'artist_search' | 'song_search' | 'keyword_search';

export interface DailyRecommendStrategy {
  id: string;
  type: RecommendStrategyType;
  weight: number;
  queries: string[];
  reason: string;
}

export interface DailyRecommendAlgorithm {
  version: number;
  date: string;
  daily_seed: number;
  target_count: number;
  profile: {
    top_artists: Array<{ name: string; play_count: number }>;
    top_songs: Array<{ name: string; singer: string; play_count: number }>;
    total_plays: number;
    active_days: number;
  };
  strategies: DailyRecommendStrategy[];
  exclusions: {
    match_mode: string;
    songs: Array<{ title: string; artist: string }>;
  };
  shuffle: { algorithm: string; seed: number };
}

export interface DailyRecommendItem {
  song: PluginSearchResult;
  reason: string;
  strategyId: string;
  pluginName: string;
  /** lx 源原始条目：存在时播放走 lx:// 链路（与移动端 pluginFormat='lx' 对齐） */
  lxItem?: LxSearchResultItem;
  /** 网盘载荷：存在时播放走 cloud:// 链路（与移动端对齐）；fileJson 为 CloudFile.toJson() 串，便于缓存序列化 */
  cloudCtx?: { providerId: string; accountId: string; providerName: string; fileJson: string };
  /** 本地库载荷：存在时播放走本地文件链路；渲染时按路径从曲库查回完整 Song */
  localPath?: string;
}

/** 结果直接来自服务端 score_daily_recommend 的最终有序列表；batch 仅为视图兼容保留 */
export interface DailyRecommendResult {
  algorithm: DailyRecommendAlgorithm;
  items: DailyRecommendItem[];
  batch: number;
}

export class DailyRecommendError extends Error {
  readonly kind: 'not_logged_in' | 'network';
  constructor(kind: 'not_logged_in' | 'network', message: string) {
    super(message);
    this.kind = kind;
  }
}