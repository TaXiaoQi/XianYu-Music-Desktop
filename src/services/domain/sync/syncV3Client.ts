import { signedRequest } from '../../auth/authService';
import { asRawRecord } from '../../../utils/rawData';
import {
  chunkArray,
  isSyncV3Domain,
  stableStringify,
  type SyncV3Domain,
} from './syncV3Records';

export * from './syncV3Records';

const STATE_VERSION = 1;
const STORAGE_PREFIX = 'xianyu_sync_v3_state_';
const PUSH_BATCH_SIZE = 50;
const DEFAULT_PULL_LIMIT = 500;
const MAX_PULL_PAGES = 200;
const MAX_CONFLICT_ROUNDS = 3;
const OVERWRITE_PUSH_ROUNDS = 8;
const MAX_OVERWRITE_PULL_PAGES = 500;

export interface SyncV3Mutation {
  mutation_id: string;
  domain: SyncV3Domain;
  id: string;
  op: 'upsert' | 'delete';
  base_rev: number;
  payload: unknown;
}

export interface SyncV3Record {
  domain: SyncV3Domain;
  record_id: string;
  seq: number;
  rev: number;
  deleted: boolean;
  payload: unknown;
}

export interface SyncV3BaselineEntry {
  deleted: boolean;
  payload?: unknown;
}

export type SyncV3Baseline = Record<string, SyncV3BaselineEntry>;

export interface SyncV3DomainAdapter {
  domain: SyncV3Domain;
  /** false: 不根据“基线有而本地无”生成 delete（history/settings/cloud_creds）。 */
  syncDeletes?: boolean;
  /** false: 拉取应用后不把本地规整值回写基线（LWW 域需保留远端基线以触发本地较新回推）。 */
  normalizeBaseline?: boolean;
  collect(baseline: SyncV3Baseline): Promise<Record<string, unknown>>;
  apply(records: SyncV3Record[]): Promise<void>;
  /** 覆盖下载应用：忽略常规 LWW 跳过策略，以云端快照为准写入本地。 */
  applyOverwrite?(records: SyncV3Record[]): Promise<void>;
  /** 覆盖下载清理：删除本地存在但不在云端全量 activeIds 中的残留项。 */
  pruneMissing?(activeIds: ReadonlySet<string>, previousBaseline: SyncV3Baseline): Promise<void>;
}

export interface SyncV3ConflictInfo {
  mutation: SyncV3Mutation;
  current: { rev: number; deleted: boolean; payload: unknown };
}

export interface SyncV3Transport {
  manifest(userId: string): Promise<unknown>;
  pull(body: Record<string, unknown>): Promise<unknown>;
  push(body: Record<string, unknown>): Promise<unknown>;
  deleteMissing?(body: Record<string, unknown>): Promise<unknown>;
}

export interface SyncV3Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SyncV3EngineOptions {
  userId: string;
  deviceId: string;
  storage?: SyncV3Storage;
  transport?: SyncV3Transport;
  now?: () => number;
  onConflict?(info: SyncV3ConflictInfo): void;
  onInvalid?(mutation: SyncV3Mutation): void;
  onLog?(message: string): void;
}

export interface SyncV3SyncOptions {
  mode?: 'sync' | 'pull' | 'push';
  force?: boolean;
  limit?: number;
}

export interface SyncV3SyncResult {
  pulled: number;
  pushed: number;
  applied: number;
  conflicts: number;
  invalid: number;
  skippedPullDomains: SyncV3Domain[];
}

interface PersistedState {
  version: number;
  cursors: Record<string, number>;
  recordRevs: Record<string, Record<string, number>>;
  outbox: SyncV3Mutation[];
  baselines: Record<string, Record<string, SyncV3BaselineEntry>>;
}

const memoryStorage = new Map<string, string>();

function defaultStorage(): SyncV3Storage {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // 隐私模式/测试环境不可用时退回内存
  }
  return {
    getItem: (key) => memoryStorage.get(key) ?? null,
    setItem: (key, value) => { memoryStorage.set(key, value); },
  };
}

function createDefaultTransport(): SyncV3Transport {
  const options = { fetchTimeoutMs: 15_000, timeoutMs: 20_000 };
  return {
    manifest: (userId) => signedRequest<unknown>('sync_v3_manifest', { user_id: userId }, options),
    pull: (body) => signedRequest<unknown>('sync_v3_pull', body, options),
    push: (body) => signedRequest<unknown>('sync_v3_push', body, { fetchTimeoutMs: 25_000, timeoutMs: 30_000 }),
    deleteMissing: (body) => signedRequest<unknown>('sync_v3_delete_missing', body, {
      fetchTimeoutMs: 25_000,
      timeoutMs: 30_000,
    }),
  };
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function createMutationId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function emptyState(): PersistedState {
  return { version: STATE_VERSION, cursors: {}, recordRevs: {}, outbox: [], baselines: {} };
}

function sanitizeState(raw: unknown): PersistedState {
  const state = emptyState();
  const record = asRawRecord(raw);
  if (!record || record.version !== STATE_VERSION) return state;

  const cursors = asRawRecord(record.cursors);
  if (cursors) {
    for (const [domain, value] of Object.entries(cursors)) {
      if (isSyncV3Domain(domain) && typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        state.cursors[domain] = value;
      }
    }
  }

  const recordRevs = asRawRecord(record.recordRevs);
  if (recordRevs) {
    for (const [domain, revsRaw] of Object.entries(recordRevs)) {
      if (!isSyncV3Domain(domain)) continue;
      const revs = asRawRecord(revsRaw);
      if (!revs) continue;
      const cleaned: Record<string, number> = {};
      for (const [id, rev] of Object.entries(revs)) {
        if (typeof rev === 'number' && Number.isFinite(rev) && rev >= 0) cleaned[id] = rev;
      }
      state.recordRevs[domain] = cleaned;
    }
  }

  const baselines = asRawRecord(record.baselines);
  if (baselines) {
    for (const [domain, entriesRaw] of Object.entries(baselines)) {
      if (!isSyncV3Domain(domain)) continue;
      const entries = asRawRecord(entriesRaw);
      if (!entries) continue;
      const cleaned: Record<string, SyncV3BaselineEntry> = {};
      for (const [id, entryRaw] of Object.entries(entries)) {
        const entry = asRawRecord(entryRaw);
        if (!entry) continue;
        cleaned[id] = {
          deleted: entry.deleted === true,
          ...('payload' in entry ? { payload: entry.payload } : {}),
        };
      }
      state.baselines[domain] = cleaned;
    }
  }

  if (Array.isArray(record.outbox)) {
    for (const itemRaw of record.outbox) {
      const item = asRawRecord(itemRaw);
      if (!item) continue;
      const domain = item.domain;
      const id = item.id;
      const op = item.op;
      const mutationId = item.mutation_id;
      if (!isSyncV3Domain(domain) || typeof id !== 'string' || !id
        || (op !== 'upsert' && op !== 'delete') || typeof mutationId !== 'string' || !mutationId) {
        continue;
      }
      state.outbox.push({
        mutation_id: mutationId,
        domain,
        id,
        op,
        base_rev: Math.max(0, Math.floor(finiteNumber(item.base_rev))),
        payload: op === 'delete' ? null : item.payload,
      });
    }
  }
  return state;
}

function parseManifest(raw: unknown): Record<string, { seq: number; count: number }> {
  const record = asRawRecord(raw);
  const domains = asRawRecord(record?.domains);
  const result: Record<string, { seq: number; count: number }> = {};
  if (!domains) return result;
  for (const [domain, value] of Object.entries(domains)) {
    if (!isSyncV3Domain(domain)) continue;
    const entry = asRawRecord(value);
    if (!entry) continue;
    result[domain] = {
      seq: Math.max(0, Math.floor(finiteNumber(entry.seq))),
      count: Math.max(0, Math.floor(finiteNumber(entry.count))),
    };
  }
  return result;
}

function parseRecords(raw: unknown): SyncV3Record[] {
  const record = asRawRecord(raw);
  if (!Array.isArray(record?.records)) return [];
  const result: SyncV3Record[] = [];
  for (const itemRaw of record.records) {
    const item = asRawRecord(itemRaw);
    if (!item || !isSyncV3Domain(item.domain) || typeof item.record_id !== 'string'
      || !item.record_id || typeof item.seq !== 'number' || !Number.isFinite(item.seq)
      || typeof item.rev !== 'number' || !Number.isFinite(item.rev)) {
      continue;
    }
    result.push({
      domain: item.domain,
      record_id: item.record_id,
      seq: item.seq,
      rev: item.rev,
      deleted: item.deleted === true,
      payload: item.payload,
    });
  }
  return result;
}

function parsePushResults(raw: unknown): {
  results: Array<{
    mutation_id: string;
    status: 'applied' | 'conflict' | 'invalid';
    rev?: number;
    seq?: number;
    current?: { rev: number; deleted: boolean; payload: unknown };
  }>;
} {
  const record = asRawRecord(raw);
  const results: Array<{
    mutation_id: string;
    status: 'applied' | 'conflict' | 'invalid';
    rev?: number;
    seq?: number;
    current?: { rev: number; deleted: boolean; payload: unknown };
  }> = [];
  if (!Array.isArray(record?.results)) return { results };
  for (const itemRaw of record.results) {
    const item = asRawRecord(itemRaw);
    if (!item || typeof item.mutation_id !== 'string') continue;
    if (item.status !== 'applied' && item.status !== 'conflict' && item.status !== 'invalid') continue;
    let current: { rev: number; deleted: boolean; payload: unknown } | undefined;
    const currentRaw = asRawRecord(item.current);
    if (currentRaw && typeof currentRaw.rev === 'number' && Number.isFinite(currentRaw.rev)) {
      current = { rev: currentRaw.rev, deleted: currentRaw.deleted === true, payload: currentRaw.payload };
    }
    results.push({
      mutation_id: item.mutation_id,
      status: item.status,
      ...(typeof item.rev === 'number' && Number.isFinite(item.rev) ? { rev: item.rev } : {}),
      ...(typeof item.seq === 'number' && Number.isFinite(item.seq) ? { seq: item.seq } : {}),
      ...(current ? { current } : {}),
    });
  }
  return { results };
}

function samePayload(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

export class SyncV3Engine {
  readonly userId: string;
  readonly deviceId: string;
  private readonly storage: SyncV3Storage;
  private readonly storageKey: string;
  private readonly transport: SyncV3Transport;
  private readonly options: SyncV3EngineOptions;
  private state: PersistedState;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: SyncV3EngineOptions) {
    this.options = options;
    this.userId = options.userId;
    this.deviceId = options.deviceId;
    this.storage = options.storage ?? defaultStorage();
    this.storageKey = `${STORAGE_PREFIX}${this.userId}`;
    this.transport = options.transport ?? createDefaultTransport();
    this.state = this.loadState();
  }

  get cursor(): Record<string, number> { return this.state.cursors; }
  get outbox(): SyncV3Mutation[] { return this.state.outbox; }
  get baselines(): Record<string, SyncV3Baseline> { return this.state.baselines; }

  getBaseline(domain: SyncV3Domain): SyncV3Baseline {
    return this.state.baselines[domain] ?? {};
  }

  private loadState(): PersistedState {
    try {
      const rawText = this.storage.getItem(this.storageKey);
      if (!rawText) return emptyState();
      return sanitizeState(JSON.parse(rawText) as unknown);
    } catch {
      return emptyState();
    }
  }

  private persist(): void {
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.state));
    } catch (error) {
      this.options.onLog?.(`syncV3 持久化失败: ${String(error)}`);
    }
  }

  private getRevs(domain: SyncV3Domain): Record<string, number> {
    if (!this.state.recordRevs[domain]) this.state.recordRevs[domain] = {};
    return this.state.recordRevs[domain];
  }

  private setBaselineFromRecord(record: SyncV3Record): void {
    if (!this.state.baselines[record.domain]) this.state.baselines[record.domain] = {};
    this.state.baselines[record.domain][record.record_id] = record.deleted
      ? { deleted: true }
      : { deleted: false, payload: record.payload };
    this.getRevs(record.domain)[record.record_id] = record.rev;
  }

  private async applyPulledRecords(
    adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>,
    records: SyncV3Record[],
    overwrite = false,
  ): Promise<number> {
    let applied = 0;
    for (const domain of Object.keys(adapters) as SyncV3Domain[]) {
      const domainRecords = records.filter((record) => record.domain === domain);
      if (domainRecords.length === 0) continue;
      const adapter = adapters[domain];
      if (!adapter) continue;
      if (overwrite && adapter.applyOverwrite) {
        await adapter.applyOverwrite(domainRecords);
      } else {
        await adapter.apply(domainRecords);
      }
      applied += domainRecords.length;
      for (const record of domainRecords) this.setBaselineFromRecord(record);

      // 应用后按本地规整后的等价记录回落基线，避免路径映射/本端补充字段造成回推风暴。
      if (adapter.normalizeBaseline !== false) {
        const local = await adapter.collect(this.getBaseline(domain));
        const touched = new Set(domainRecords.map((record) => record.record_id));
        const baseline = this.getBaseline(domain);
        for (const id of touched) {
          if (id in local) {
            baseline[id] = { deleted: false, payload: local[id] };
          } else if (!baseline[id]?.deleted) {
            // 适配器未在本地落地该记录（如本端跳过/仅补缺策略）：基线标 deleted，
            // 防止下一轮把“本地没有”误判成用户删除而回传 tombstone。
            baseline[id] = { deleted: true };
          }
        }
      }
      this.persist();
    }
    return applied;
  }

  private async pullDomains(
    domains: SyncV3Domain[],
    adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>,
    result: SyncV3SyncResult,
    limit: number,
  ): Promise<void> {
    let manifestRaw: unknown;
    try {
      manifestRaw = await this.transport.manifest(this.userId);
    } catch (error) {
      this.options.onLog?.(`syncV3 manifest 失败: ${String(error)}`);
      throw error;
    }
    const manifest = parseManifest(manifestRaw);
    const pullDomains: SyncV3Domain[] = [];
    for (const domain of domains) {
      if (!adapters[domain]) continue;
      const remote = manifest[domain];
      const cursor = this.state.cursors[domain] ?? 0;
      if (!remote || remote.seq <= cursor) {
        result.skippedPullDomains.push(domain);
        continue;
      }
      pullDomains.push(domain);
    }
    if (pullDomains.length === 0) return;

    let hasMore = true;
    for (let page = 0; hasMore && page < MAX_PULL_PAGES; page++) {
      const cursors: Record<string, number> = {};
      for (const domain of pullDomains) cursors[domain] = this.state.cursors[domain] ?? 0;
      const raw = await this.transport.pull({
        user_id: this.userId,
        cursors,
        limit,
      });
      const pageRecord = asRawRecord(raw);
      const records = parseRecords(raw);
      if (records.length > 0) {
        result.pulled += records.length;
        result.applied += await this.applyPulledRecords(adapters, records);
      }
      const nextCursors = asRawRecord(pageRecord?.next_cursors);
      if (nextCursors) {
        for (const domain of pullDomains) {
          const next = nextCursors[domain];
          if (typeof next === 'number' && Number.isFinite(next) && next >= 0) {
            const current = this.state.cursors[domain] ?? 0;
            this.state.cursors[domain] = Math.max(current, Math.floor(next));
          }
        }
      }
      // 服务端缺 next_cursors 时用本页最大 seq 兜底推进，避免同页死循环。
      for (const domain of pullDomains) {
        if (nextCursors && typeof nextCursors[domain] === 'number') continue;
        const maxSeq = records
          .filter((record) => record.domain === domain)
          .reduce((max, record) => Math.max(max, record.seq), this.state.cursors[domain] ?? 0);
        this.state.cursors[domain] = maxSeq;
      }
      this.persist();
      hasMore = pageRecord?.has_more === true;
    }
  }

  private advanceCursors(
    domains: SyncV3Domain[],
    records: SyncV3Record[],
    nextCursors: Record<string, unknown> | null | undefined,
  ): void {
    for (const domain of domains) {
      const next = nextCursors?.[domain];
      if (typeof next === 'number' && Number.isFinite(next) && next >= 0) {
        this.state.cursors[domain] = Math.max(
          this.state.cursors[domain] ?? 0,
          Math.floor(next),
        );
        continue;
      }
      // 服务端缺 next_cursors 时用本页最大 seq 兜底推进，避免同页死循环。
      const maxSeq = records
        .filter((record) => record.domain === domain)
        .reduce((max, record) => Math.max(max, record.seq), this.state.cursors[domain] ?? 0);
      this.state.cursors[domain] = maxSeq;
    }
  }

  private async callDeleteMissing(body: Record<string, unknown>): Promise<void> {
    if (this.transport.deleteMissing) {
      await this.transport.deleteMissing(body);
      return;
    }
    await signedRequest<unknown>('sync_v3_delete_missing', body, {
      fetchTimeoutMs: 25_000,
      timeoutMs: 30_000,
    });
  }

  private async rebuildOutboxForDomain(
    domain: SyncV3Domain,
    adapter: SyncV3DomainAdapter,
    local: Record<string, unknown>,
    force: boolean,
  ): Promise<void> {
    const baseline = this.getBaseline(domain);
    const existing = new Map<string, SyncV3Mutation>();
    for (const mutation of this.state.outbox) {
      if (mutation.domain === domain) existing.set(mutation.id, mutation);
    }
    const next: SyncV3Mutation[] = [];
    const revs = this.getRevs(domain);

    for (const [id, payload] of Object.entries(local)) {
      const base = baseline[id];
      const changed = force || !base || base.deleted || !samePayload(base.payload, payload);
      const pending = existing.get(id);
      if (!changed) {
        continue;
      }
      if (pending && pending.op === 'upsert' && samePayload(pending.payload, payload)) {
        next.push(pending);
        continue;
      }
      next.push({
        mutation_id: createMutationId(),
        domain,
        id,
        op: 'upsert',
        base_rev: revs[id] ?? pending?.base_rev ?? 0,
        payload,
      });
    }

    if (adapter.syncDeletes !== false) {
      for (const [id, base] of Object.entries(baseline)) {
        if (id in local || base.deleted) continue;
        const pending = existing.get(id);
        if (pending && pending.op === 'delete') {
          next.push(pending);
          continue;
        }
        next.push({
          mutation_id: createMutationId(),
          domain,
          id,
          op: 'delete',
          base_rev: revs[id] ?? pending?.base_rev ?? 0,
          payload: null,
        });
      }
    }

    this.state.outbox = [
      ...this.state.outbox.filter((mutation) => mutation.domain !== domain),
      ...next,
    ];
    this.persist();
  }

  private async pushOutbox(
    domains: SyncV3Domain[],
    result: SyncV3SyncResult,
  ): Promise<void> {
    const allowed = new Set(domains);
    for (let round = 0; round < MAX_CONFLICT_ROUNDS; round++) {
      const pending = this.state.outbox.filter((mutation) => allowed.has(mutation.domain));
      if (pending.length === 0) return;
      let roundConflicts = 0;
      let hadUnknown = false;

      for (const batch of chunkArray(pending, PUSH_BATCH_SIZE)) {
        const raw = await this.transport.push({
          user_id: this.userId,
          device_id: this.deviceId,
          mutations: batch.map((mutation) => ({
            mutation_id: mutation.mutation_id,
            domain: mutation.domain,
            id: mutation.id,
            op: mutation.op,
            base_rev: mutation.base_rev,
            payload: mutation.op === 'delete' ? null : mutation.payload,
          })),
        });
        const { results } = parsePushResults(raw);
        const resultById = new Map(results.map((entry) => [entry.mutation_id, entry]));

        for (const mutation of batch) {
          const entry = resultById.get(mutation.mutation_id);
          if (!entry) {
            hadUnknown = true;
            continue;
          }
          if (entry.status === 'applied') {
            const index = this.state.outbox.findIndex((item) => item.mutation_id === mutation.mutation_id);
            if (index >= 0) this.state.outbox.splice(index, 1);
            result.pushed++;
            const rev = entry.rev ?? mutation.base_rev;
            this.getRevs(mutation.domain)[mutation.id] = rev;
            if (!this.state.baselines[mutation.domain]) this.state.baselines[mutation.domain] = {};
            this.state.baselines[mutation.domain][mutation.id] = mutation.op === 'delete'
              ? { deleted: true }
              : { deleted: false, payload: mutation.payload };
            if (typeof entry.seq === 'number' && Number.isFinite(entry.seq) && entry.seq >= 0) {
              this.state.cursors[mutation.domain] = Math.max(
                this.state.cursors[mutation.domain] ?? 0,
                Math.floor(entry.seq),
              );
            }
          } else if (entry.status === 'conflict') {
            roundConflicts++;
            result.conflicts++;
            const index = this.state.outbox.findIndex((item) => item.mutation_id === mutation.mutation_id);
            const currentRev = entry.current?.rev ?? mutation.base_rev;
            this.getRevs(mutation.domain)[mutation.id] = currentRev;
            if (index >= 0) {
              const previous = this.state.outbox[index];
              this.state.outbox[index] = {
                ...previous,
                mutation_id: createMutationId(),
                base_rev: currentRev,
              };
              this.options.onConflict?.({
                mutation: { ...this.state.outbox[index] },
                current: {
                  rev: currentRev,
                  deleted: entry.current?.deleted === true,
                  payload: entry.current?.payload,
                },
              });
            }
          } else {
            result.invalid++;
            const index = this.state.outbox.findIndex((item) => item.mutation_id === mutation.mutation_id);
            if (index >= 0) this.state.outbox.splice(index, 1);
            this.options.onInvalid?.(mutation);
          }
        }
        this.persist();
      }

      if (hadUnknown) return;
      if (roundConflicts === 0) return;
    }
  }

  async syncDomains(
    domains: SyncV3Domain[],
    adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>,
    options: SyncV3SyncOptions = {},
  ): Promise<SyncV3SyncResult> {
    const run = async (): Promise<SyncV3SyncResult> => {
      const result: SyncV3SyncResult = {
        pulled: 0, pushed: 0, applied: 0, conflicts: 0, invalid: 0, skippedPullDomains: [],
      };
      const mode = options.mode ?? 'sync';
      const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? DEFAULT_PULL_LIMIT)));
      const uniqueDomains = [...new Set(domains)];

      if (mode !== 'push') {
        await this.pullDomains(uniqueDomains, adapters, result, limit);
      }
      if (mode !== 'pull') {
        for (const domain of uniqueDomains) {
          const adapter = adapters[domain];
          if (!adapter) continue;
          const local = await adapter.collect(this.getBaseline(domain));
          await this.rebuildOutboxForDomain(domain, adapter, local, options.force === true);
        }
        await this.pushOutbox(uniqueDomains, result);
      }
      this.persist();
      return result;
    };

    return this.enqueue(run);
  }

  /**
   * 覆盖上传（本地为准保底）：强制 upsert 本地全部记录并推至 outbox 清空，
   * 随后按域调用 sync_v3_delete_missing 清理云端多余 active records，最后重写基线。
   */
  async overwriteUpload(
    domains: SyncV3Domain[],
    adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>,
  ): Promise<SyncV3SyncResult> {
    return this.enqueue(async () => {
      const result: SyncV3SyncResult = {
        pulled: 0, pushed: 0, applied: 0, conflicts: 0, invalid: 0, skippedPullDomains: [],
      };
      const targetDomains = [...new Set(domains)].filter((domain) => !!adapters[domain]);
      const localByDomain = new Map<SyncV3Domain, Record<string, unknown>>();
      for (const domain of targetDomains) {
        const adapter = adapters[domain];
        if (!adapter) continue;
        const local = await adapter.collect(this.getBaseline(domain));
        localByDomain.set(domain, local);
        await this.rebuildOutboxForDomain(domain, adapter, local, true);
      }

      const invalidBefore = result.invalid;
      for (let round = 0; round < OVERWRITE_PUSH_ROUNDS; round++) {
        const remaining = this.state.outbox.some((m) => targetDomains.includes(m.domain));
        if (!remaining) break;
        await this.pushOutbox(targetDomains, result);
      }
      const stillPending = this.state.outbox.filter((m) => targetDomains.includes(m.domain));
      if (stillPending.length > 0 || result.invalid > invalidBefore) {
        throw new Error(
          `覆盖上传失败：outbox 剩余 ${stillPending.length} 条，invalid 新增 ${result.invalid - invalidBefore} 条`,
        );
      }

      for (const domain of targetDomains) {
        const local = localByDomain.get(domain) ?? {};
        const keepIds = Object.keys(local).sort();
        await this.callDeleteMissing({
          user_id: this.userId,
          domain,
          keep_ids: keepIds,
        });
        const nextBaseline: SyncV3Baseline = {};
        for (const [id, payload] of Object.entries(local)) {
          nextBaseline[id] = { deleted: false, payload };
        }
        this.state.baselines[domain] = nextBaseline;
      }
      this.persist();
      return result;
    });
  }

  /**
   * 覆盖下载（云端为准保底）：清空目标域 outbox、cursor 归零拉全量 records，
   * 应用云端快照并清理本地不在云端 activeIds 中的残留，最后按本地落地结果重建基线。
   */
  async overwriteDownload(
    domains: SyncV3Domain[],
    adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>,
  ): Promise<SyncV3SyncResult> {
    return this.enqueue(async () => {
      const result: SyncV3SyncResult = {
        pulled: 0, pushed: 0, applied: 0, conflicts: 0, invalid: 0, skippedPullDomains: [],
      };
      const targetDomains = [...new Set(domains)].filter((domain) => !!adapters[domain]);
      const targetAdapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>> = {};
      const previousBaselines = new Map<SyncV3Domain, SyncV3Baseline>();
      const latestByDomain = new Map<SyncV3Domain, Map<string, SyncV3Record>>();
      for (const domain of targetDomains) {
        const adapter = adapters[domain];
        if (!adapter) continue;
        targetAdapters[domain] = adapter;
        previousBaselines.set(domain, { ...this.getBaseline(domain) });
        latestByDomain.set(domain, new Map());
        this.state.cursors[domain] = 0;
        this.state.baselines[domain] = {};
      }
      this.state.outbox = this.state.outbox.filter((m) => !targetDomains.includes(m.domain));
      this.persist();

      let hasMore = true;
      for (let page = 0; hasMore && page < MAX_OVERWRITE_PULL_PAGES; page++) {
        const cursors: Record<string, number> = {};
        for (const domain of targetDomains) cursors[domain] = this.state.cursors[domain] ?? 0;
        const raw = await this.transport.pull({
          user_id: this.userId,
          cursors,
          limit: DEFAULT_PULL_LIMIT,
        });
        const pageRecord = asRawRecord(raw);
        const allowed = new Set(targetDomains);
        const records = parseRecords(raw).filter((record) => allowed.has(record.domain));
        result.pulled += records.length;
        if (records.length > 0) {
          result.applied += await this.applyPulledRecords(targetAdapters, records, true);
          for (const record of records) {
            const map = latestByDomain.get(record.domain);
            const previous = map?.get(record.record_id);
            if (map && (!previous || record.seq >= previous.seq)) map.set(record.record_id, record);
          }
        }
        this.advanceCursors(targetDomains, records, asRawRecord(pageRecord?.next_cursors));
        this.persist();
        hasMore = pageRecord?.has_more === true;
        if (hasMore && page === MAX_OVERWRITE_PULL_PAGES - 1) {
          throw new Error('覆盖下载失败：云端记录分页超过上限');
        }
      }

      for (const domain of targetDomains) {
        const adapter = adapters[domain];
        if (!adapter) continue;
        const activeIds = new Set<string>();
        for (const record of latestByDomain.get(domain)?.values() ?? []) {
          if (!record.deleted) activeIds.add(record.record_id);
        }
        await adapter.pruneMissing?.(activeIds, previousBaselines.get(domain) ?? {});
        const local = await adapter.collect(this.getBaseline(domain));
        const nextBaseline: SyncV3Baseline = {};
        for (const [id, payload] of Object.entries(local)) {
          nextBaseline[id] = { deleted: false, payload };
        }
        this.state.baselines[domain] = nextBaseline;
      }
      this.persist();
      return result;
    });
  }

  private async enqueue<T>(run: () => Promise<T>): Promise<T> {
    let resolveQueue: (() => void) | undefined;
    const previous = this.queue;
    this.queue = new Promise<void>((resolve) => { resolveQueue = resolve; });
    await previous;
    try {
      return await run();
    } finally {
      resolveQueue?.();
    }
  }
}

export function createSyncV3Engine(options: SyncV3EngineOptions): SyncV3Engine {
  return new SyncV3Engine(options);
}
