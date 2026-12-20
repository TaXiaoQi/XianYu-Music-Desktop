import type { Song } from '../../types';
import type { PlaySongOptions } from './playerPlaybackTypes';

/** 最近一次在线 Rust 起播上下文：后端流下载中途失败事件（online-stream-failed）用它定位当前歌曲并触发换源 */
export interface OnlineStreamFailureContext {
  url: string;
  song: Song;
  options: PlaySongOptions;
  requestId: number;
}

/**
 * 起播请求的竞态令牌：playRequestId（新请求作废旧请求）、cancelledPlayRequestId
 * （暂停取消在途起播）、togglePlayToken（暂停/恢复按钮竞态）、
 * online-stream-failed 上下文与分享链接播放标记。
 */
export function createPlaybackRequestState() {
  let togglePlayToken = 0;
  let playRequestId = 0;
  let cancelledPlayRequestId = -1;
  let onlineStreamFailureCtx: OnlineStreamFailureContext | null = null;
  let shareLinkPlaybackActive = false;

  return {
    /** 分配新的起播请求 id（旧请求全部作废） */
    nextPlayRequestId: () => ++playRequestId,
    getPlayRequestId: () => playRequestId,
    getCancelledPlayRequestId: () => cancelledPlayRequestId,
    /** 当前起播未完成即被暂停/取消 */
    markPlayRequestCancelled: () => {
      cancelledPlayRequestId = playRequestId;
    },
    clearCancelledPlayRequest: () => {
      cancelledPlayRequestId = -1;
    },
    isPlayRequestCancelled: (requestId: number) => cancelledPlayRequestId === requestId,
    nextTogglePlayToken: () => ++togglePlayToken,
    getTogglePlayToken: () => togglePlayToken,
    /** dispose/重建时作废全部在途请求 */
    invalidateTokens: () => {
      togglePlayToken += 1;
      playRequestId += 1;
      cancelledPlayRequestId = -1;
    },
    getOnlineStreamFailureCtx: () => onlineStreamFailureCtx,
    setOnlineStreamFailureCtx: (ctx: OnlineStreamFailureContext | null) => {
      onlineStreamFailureCtx = ctx;
    },
    isShareLinkPlaybackActive: () => shareLinkPlaybackActive,
    setShareLinkPlaybackActive: (active: boolean) => {
      shareLinkPlaybackActive = active;
    },
  };
}

export type PlaybackRequestState = ReturnType<typeof createPlaybackRequestState>;
