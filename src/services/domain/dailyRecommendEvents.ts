import { getStoredAuth } from '../auth/authService';
import { requestAction } from '../auth/authHttp';
import type { DailyRecommendItem } from './dailyRecommendTypes';
import type { Song } from '../../types';

export type RecommendEventType =
  | 'expose'
  | 'click'
  | 'play'
  | 'finish'
  | 'skip'
  | 'favorite'
  | 'playlist'
  | 'dislike';

export interface RecommendEventMeta {
  song_name: string;
  singer: string;
  strategy_id: string;
  source: string;
  source_id: string;
  position: number;
}

const MODEL_VERSION = 'daily-v1-rules';
const DEFAULT_SCENE = 'daily';
const MAX_BATCH = 200;
/** 推荐条目元数据有效期：超过后不再按歌名/路径回查，避免旧批次污染后续播放/收藏归因。 */
const META_TTL_MS = 24 * 60 * 60 * 1000;

const metaByPath = new Map<string, RecommendEventMeta>();
const metaBySong = new Map<string, RecommendEventMeta>();
let metaRegisteredAt = 0;

let activePath: string | null = null;
let activeMeta: RecommendEventMeta | null = null;
let exposureSequence = 0;
let lastExposureSignature = '';
let lastExposureAt = 0;

// 事件发送队列：同一微任务内收集的事件合并成一个请求，并严格串行发送，
// 保证 skip(旧歌) 一定先于 play(新歌) 到达服务端。
const pendingEvents: Array<Record<string, unknown>> = [];
let flushScheduled = false;
let flushChain: Promise<void> = Promise.resolve();

function clip(value: string, maxChars: number): string {
  const chars = Array.from(String(value || ''));
  return chars.length <= maxChars ? chars.join('') : chars.slice(0, maxChars).join('');
}

function songKey(title: string, artist: string): string {
  return `${String(title || '').trim().toLowerCase()}\u001f${String(artist || '').trim().toLowerCase()}`;
}

function makeEventId(): string {
  const cryptoApi = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) {
    try {
      return cryptoApi.randomUUID();
    } catch {
      /* fallback */
    }
  }
  exposureSequence += 1;
  return `evt-${Date.now().toString(36)}-${exposureSequence}-${Math.random().toString(36).slice(2, 10)}`;
}

function itemTitle(item: DailyRecommendItem): string {
  return String(item.song?.title || item.song?.name || '').trim();
}

function itemArtist(item: DailyRecommendItem): string {
  return String(item.song?.artist || '').trim();
}

function itemSource(item: DailyRecommendItem): { source: string; sourceId: string } {
  if (item.cloudCtx) {
    let sourceId = '';
    try {
      const parsed = JSON.parse(item.cloudCtx.fileJson || '{}') as { id?: unknown };
      sourceId = parsed?.id != null ? String(parsed.id) : '';
    } catch {
      /* 载荷损坏时忽略来源 ID */
    }
    return {
      source: item.cloudCtx.providerId || '',
      sourceId: sourceId || item.cloudCtx.fileJson?.slice(0, 128) || '',
    };
  }
  if (item.localPath) {
    return { source: 'local', sourceId: item.localPath };
  }
  if (item.lxItem) {
    return {
      source: item.lxItem.source || 'lx',
      sourceId: String(item.lxItem.songmid || item.lxItem.songId || ''),
    };
  }
  return {
    source: item.song?.platform || '',
    sourceId: String(item.song?.platformId || item.song?.id || ''),
  };
}

function metaFromItem(item: DailyRecommendItem, position: number): RecommendEventMeta {
  const { source, sourceId } = itemSource(item);
  return {
    song_name: clip(itemTitle(item), 200),
    singer: clip(itemArtist(item), 200),
    strategy_id: clip(item.strategyId || '', 32),
    source: clip(source, 32),
    source_id: clip(sourceId, 128),
    position: Math.max(0, Math.floor(position)),
  };
}

function eventPayload(meta: RecommendEventMeta, eventType: RecommendEventType, playMs = 0): Record<string, unknown> {
  return {
    event_type: eventType,
    song_name: meta.song_name,
    singer: meta.singer,
    strategy_id: meta.strategy_id,
    source: meta.source,
    source_id: meta.source_id,
    position: meta.position,
    scene: DEFAULT_SCENE,
    play_ms: Math.max(0, Math.round(playMs)),
    model_version: MODEL_VERSION,
  };
}

function clearMetaRegistry(): void {
  metaByPath.clear();
  metaBySong.clear();
  metaRegisteredAt = 0;
}

function findMeta(path?: string | null, title?: string | null, artist?: string | null): RecommendEventMeta | null {
  if (metaRegisteredAt === 0) return null;
  if (Date.now() - metaRegisteredAt > META_TTL_MS) {
    clearMetaRegistry();
    return null;
  }
  if (path) {
    const byPath = metaByPath.get(path);
    if (byPath) return byPath;
  }
  if (title) {
    const bySong = metaBySong.get(songKey(title, artist || ''));
    if (bySong) return bySong;
  }
  return null;
}

function getAuthContext(): { ciyuanxiId: string } | null {
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim() ?? '';
  return ciyuanxiId ? { ciyuanxiId } : null;
}

async function postEventChunk(events: Array<Record<string, unknown>>): Promise<void> {
  const ctx = getAuthContext();
  if (!ctx || events.length === 0) return;
  const prepared = events.map((event) => ({
    event_id: makeEventId(),
    ...event,
  }));
  try {
    await requestAction('report_recommend_events', {
      ciyuanxi_id: ctx.ciyuanxiId,
      events: prepared,
    });
  } catch {
    // 埋点失败绝不影响播放/收藏/推荐生成主流程
  }
}

/** 入队事件：微任务合并同批事件，经 flushChain 串行分片发送（不丢超过 MAX_BATCH 的事件）。 */
function enqueueEvents(events: Array<Record<string, unknown>>): void {
  if (events.length === 0) return;
  pendingEvents.push(...events);
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(() => {
    flushScheduled = false;
    flushChain = flushChain.then(async () => {
      while (pendingEvents.length > 0) {
        const chunk = pendingEvents.splice(0, MAX_BATCH);
        await postEventChunk(chunk);
      }
    });
    void flushChain;
  });
}

/**
 * 注册当前日推条目的元数据，供点击/播放/收藏/不喜欢事件按路径或歌名回查。
 * 每次调用视为新一批推荐：先清空上一批映射，避免旧条目长期残留造成错误归因。
 */
export function registerDailyRecommendItems(
  items: DailyRecommendItem[],
  songs: Song[] = [],
): RecommendEventMeta[] {
  clearMetaRegistry();
  const metas: RecommendEventMeta[] = [];
  items.forEach((item, index) => {
    const meta = metaFromItem(item, index + 1);
    metas.push(meta);
    const path = songs[index]?.path || '';
    if (path) metaByPath.set(path, meta);
    const title = meta.song_name;
    const artist = meta.singer;
    if (title) {
      metaBySong.set(songKey(title, artist), meta);
      const song = songs[index];
      if (song?.title || song?.name) {
        metaBySong.set(songKey(song.title || song.name || '', song.artist || ''), meta);
      }
    }
  });
  metaRegisteredAt = metas.length > 0 ? Date.now() : 0;
  return metas;
}

/** 推荐列表实际展示时上报曝光（30 秒内相同批次去重）。 */
export function trackDailyRecommendExposure(items: DailyRecommendItem[], songs: Song[] = []): void {
  const metas = registerDailyRecommendItems(items, songs);
  const ctx = getAuthContext();
  if (!ctx || metas.length === 0) return;
  const signature = `${ctx.ciyuanxiId}|${metas
    .map((m) => `${m.song_name}\u001f${m.singer}\u001f${m.strategy_id}\u001f${m.position}`)
    .join('\u001e')}`;
  const now = Date.now();
  if (signature === lastExposureSignature && now - lastExposureAt < 30_000) {
    return;
  }
  lastExposureSignature = signature;
  lastExposureAt = now;
  enqueueEvents(metas.map((meta) => eventPayload(meta, 'expose')));
}

/** 用户点击日推歌曲（播放按钮/双击/播放全部首曲）时上报。 */
export function trackDailyRecommendClick(song: Song | string | null | undefined): void {
  if (!song) return;
  const path = typeof song === 'string' ? song : song.path;
  const title = typeof song === 'string' ? '' : (song.title || song.name || '');
  const artist = typeof song === 'string' ? '' : (song.artist || '');
  const meta = findMeta(path, title, artist);
  if (!meta) return;
  enqueueEvents([eventPayload(meta, 'click')]);
}

/** 播放真正开始（音频就绪）时记录一次 play。 */
export function trackDailyRecommendPlaybackPlay(song: Song | null | undefined, positionSecs = 0): void {
  if (!song?.path) return;
  const meta = findMeta(song.path, song.title || song.name, song.artist);
  if (!meta) return;
  if (activePath === song.path) return;
  activePath = song.path;
  activeMeta = meta;
  enqueueEvents([eventPayload(meta, 'play', Math.max(0, positionSecs) * 1000)]);
}

/** 自然播完：记录 finish 与本次播放时长。 */
export function trackDailyRecommendPlaybackFinish(
  song: Song | null | undefined,
  positionSecs = 0,
  durationSecs = 0,
): void {
  if (!song?.path) return;
  if (activePath !== song.path || !activeMeta) return;
  const meta = activeMeta;
  activePath = null;
  activeMeta = null;
  const played = durationSecs > 0
    ? Math.min(Math.max(0, positionSecs), durationSecs)
    : Math.max(0, positionSecs);
  enqueueEvents([eventPayload(meta, 'finish', played * 1000)]);
}

/** 切歌/清空队列等提前离开：记录 skip 与已播放时长。 */
export function trackDailyRecommendPlaybackSkip(
  song: Song | null | undefined,
  positionSecs = 0,
): void {
  if (!song?.path) return;
  if (activePath !== song.path || !activeMeta) return;
  const meta = activeMeta;
  activePath = null;
  activeMeta = null;
  enqueueEvents([eventPayload(meta, 'skip', Math.max(0, positionSecs) * 1000)]);
}

/** 收藏/加歌单/不喜欢：与既有反馈接口并行写入推荐行为流水。 */
export function trackDailyRecommendFeedback(
  songName: string,
  singer: string,
  eventType: Extract<RecommendEventType, 'favorite' | 'playlist' | 'dislike'>,
): void {
  const title = String(songName || '').trim();
  if (!title) return;
  const found = findMeta(null, title, singer);
  // 收藏/加歌单是全站通用入口：只记录属于日推条目的信号，避免污染日推漏斗
  if (!found && eventType !== 'dislike') return;
  const meta = found ?? {
    song_name: clip(title, 200),
    singer: clip(String(singer || '').trim(), 200),
    strategy_id: '',
    source: '',
    source_id: '',
    position: 0,
  };
  enqueueEvents([eventPayload(meta, eventType)]);
}

export function resetDailyRecommendEventsForTests(): void {
  clearMetaRegistry();
  activePath = null;
  activeMeta = null;
  exposureSequence = 0;
  lastExposureSignature = '';
  lastExposureAt = 0;
  pendingEvents.length = 0;
  flushScheduled = false;
  flushChain = Promise.resolve();
}
