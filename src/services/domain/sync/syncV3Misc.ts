import type { HistoryItem } from '../../../types';
import { asRawRecord } from '../../../utils/rawData';
import {
  historyRecordId,
  type SyncV3Baseline,
  type SyncV3DomainAdapter,
  type SyncV3Record,
} from './syncV3Client';
import { mergeHistory } from '../historySync';
import { CloudCredentialsStore } from '../../cloud/cloudCredentialsStore';

export interface HistoryV3CollectionsPort {
  recentSongs: HistoryItem[];
  setRecentSongs(items: HistoryItem[]): void;
}

export interface CloudCredsV3Deps {
  getUserId(): string | null;
  store?: Pick<CloudCredentialsStore, 'exportForSync' | 'importFromSync'>;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function parseHistoryItem(raw: unknown): HistoryItem | null {
  const record = asRawRecord(raw);
  if (!record) return null;
  const path = text(record.path) || text(record.songPath);
  const playedAt = typeof record.playedAt === 'number' && Number.isFinite(record.playedAt)
    ? record.playedAt
    : 0;
  if (!path) return null;
  return { path, playedAt };
}

export function createHistoryV3Adapter(collections: HistoryV3CollectionsPort): SyncV3DomainAdapter {
  return {
    domain: 'history',
    syncDeletes: false,
    normalizeBaseline: false,
    async collect(_baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      const records: Record<string, unknown> = {};
      for (const item of collections.recentSongs) {
        if (!item.path) continue;
        records[historyRecordId(item)] = { path: item.path, playedAt: item.playedAt };
      }
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      const remote: HistoryItem[] = [];
      for (const record of records) {
        if (record.deleted) continue;
        const item = parseHistoryItem(record.payload);
        if (item) remote.push(item);
      }
      if (remote.length === 0) return;
      collections.setRecentSongs(mergeHistory(collections.recentSongs, remote));
    },
  };
}

export function createCloudCredsV3Adapter(deps: CloudCredsV3Deps): SyncV3DomainAdapter {
  const getStore = () => deps.store ?? CloudCredentialsStore.instance;
  return {
    domain: 'cloud_creds',
    syncDeletes: false,
    normalizeBaseline: false,
    async collect(_baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      const userId = deps.getUserId();
      if (!userId) return {};
      const sealed = await getStore().exportForSync(userId);
      if (!sealed) return {};
      return { default: { sealed } };
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      const userId = deps.getUserId();
      if (!userId) return;
      for (const record of records) {
        if (record.deleted) continue;
        const sealed = text(asRawRecord(record.payload)?.sealed);
        if (!sealed) continue;
        await getStore().importFromSync(sealed, userId);
      }
    },
  };
}
