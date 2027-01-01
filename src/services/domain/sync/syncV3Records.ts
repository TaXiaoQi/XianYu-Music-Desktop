import md5 from 'blueimp-md5';

/** Sync V3 跨端统一 record_id / 变更比较等纯函数（无 Vue/store 依赖）。 */

export const SYNC_V3_DOMAINS = [
  'favorites',
  'playlists',
  'playlist_songs',
  'plugins',
  'subscriptions',
  'settings',
  'history',
  'cloud_creds',
] as const;

export type SyncV3Domain = (typeof SYNC_V3_DOMAINS)[number];

/** 公共设置 12 键：三端同名 canonical record_id。 */
export const SYNC_V3_SETTING_KEYS = [
  'volume',
  'playMode',
  'keepScreenOn',
  'onlineQuality',
  'libraryMinDurationSeconds',
  'libraryMinFileSizeMb',
  'showLyricsTranslation',
  'lyricFontSize',
  'lyricOffsetMs',
  'streamCacheSizeMB',
  'autoResumeAfterInterruption',
  'showRealQualitySizes',
] as const;

export type SyncV3SettingKey = (typeof SYNC_V3_SETTING_KEYS)[number];

export function isSyncV3Domain(value: unknown): value is SyncV3Domain {
  return typeof value === 'string' && SYNC_V3_DOMAINS.some((domain) => domain === value);
}

export function isSyncV3SettingKey(value: unknown): value is SyncV3SettingKey {
  return typeof value === 'string' && SYNC_V3_SETTING_KEYS.some((key) => key === value);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

const ONLINE_FAVORITE_PREFIXES = ['lx://', 'plugin://', 'http://', 'https://', 'remote://'];

export function isOnlineFavoritePath(path: string): boolean {
  return ONLINE_FAVORITE_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export interface FavoriteIdentity {
  path?: string;
  title?: string;
  name?: string;
  artist?: string;
}

/** favorites: 在线按 path md5；本地按 title|artist|local，两者皆空回退 path md5。 */
export function favoriteRecordId(input: FavoriteIdentity): string {
  const path = (input.path ?? '').trim();
  if (isOnlineFavoritePath(path)) return `fav_${md5(path)}`;
  const title = (input.title ?? input.name ?? '').trim();
  const artist = (input.artist ?? '').trim();
  if (title === '' && artist === '') return `fav_${md5(path)}`;
  return `fav_${md5(`${title}|${artist}|local`)}`;
}

export function subscriptionRecordId(url: string): string {
  return `sub_${md5(url)}`;
}

export function historyRecordId(item: unknown): string {
  return `hist:${md5(stableStringify(item))}`;
}

/** playlist_songs: ps:<playlistCloudId>:<songHash>，总长截断到 191。 */
export function playlistSongRecordId(playlistCloudId: string, songHash: string): string {
  return `ps:${playlistCloudId}:${songHash}`.slice(0, 191);
}

export function playlistStableLocalId(localId: string, name: string, createdAt: unknown): string {
  return `pl_${md5(`${localId}|${name}|${String(createdAt ?? '')}`).slice(0, 24)}`;
}

export interface SyncV3LocalEntry {
  payload: unknown;
}

/**
 * 本地记录表 ↔ 已同步基线 diff：新/变更 → upsert，基线有但本地无 → delete。
 * 这是纯函数版本，实际引擎还需保留 outbox 中未确认的 base_rev 与 mutation_id。
 */
export function diffLocalRecords(
  baseline: Record<string, unknown>,
  local: Record<string, SyncV3LocalEntry>,
  options?: { syncDeletes?: boolean },
): Array<{ id: string; op: 'upsert' | 'delete'; payload: unknown }> {
  const changes: Array<{ id: string; op: 'upsert' | 'delete'; payload: unknown }> = [];
  for (const [id, entry] of Object.entries(local)) {
    if (!(id in baseline) || stableStringify(baseline[id]) !== stableStringify(entry.payload)) {
      changes.push({ id, op: 'upsert', payload: entry.payload });
    }
  }
  if (options?.syncDeletes !== false) {
    for (const id of Object.keys(baseline)) {
      if (!(id in local)) changes.push({ id, op: 'delete', payload: null });
    }
  }
  return changes;
}

/** settings 分节 LWW：本地时间更新，或时间相等时 deviceId 字典序更大者获胜。 */
export function settingsLocalWins(
  localMs: number,
  remoteMs: number,
  localDeviceId: string,
  remoteDeviceId: string,
): boolean {
  if (localMs !== remoteMs) return localMs > remoteMs;
  return localDeviceId > remoteDeviceId;
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  const step = Math.max(1, Math.floor(size));
  for (let index = 0; index < items.length; index += step) {
    result.push(items.slice(index, index + step));
  }
  return result;
}
