import type { PluginSource } from '../../../types';
import { asRawRecord } from '../../../utils/rawData';
import {
  subscriptionRecordId,
  type SyncV3Baseline,
  type SyncV3DomainAdapter,
  type SyncV3Record,
} from './syncV3Client';
import {
  decodeBase64,
  encodeBase64,
  encryptUserVars,
  decryptUserVars,
  fetchScriptFromUrl,
  pluginHasHttpSource,
  contentHash as pluginContentHash,
} from '../pluginSync';
import {
  addSubscription,
  getSubscriptions,
  removeSubscriptionsByUrls,
  updateSubscription,
} from '../pluginEngineStore';
import { getStoredPlugins, getPluginUserVariableValues } from '../pluginEngineBase';
import { setPluginUserVariableValues } from '../pluginEngineUserVars';
import {
  getPluginScript,
  loadPlugins,
  removePluginSource,
  restorePluginFromSync,
} from '../pluginEngineStore';

export interface PluginsV3Deps {
  getUserId(): string | null;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parsePluginSource(raw: unknown, fallbackId: string): PluginSource | null {
  const record = asRawRecord(raw);
  if (!record) return null;
  const rawFormat = record.format;
  const format = rawFormat === 'lx' || rawFormat === 'musicfree' || rawFormat === 'baka'
    || rawFormat === 'anime' || rawFormat === 'unknown'
    ? rawFormat
    : 'unknown';
  const sources = Array.isArray(record.sources)
    ? record.sources.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id: text(record.id) || fallbackId,
    name: text(record.name) || text(record.id) || fallbackId,
    format,
    version: text(record.version),
    author: text(record.author),
    description: text(record.description),
    filePath: text(record.filePath),
    ...(text(record.sourceUrl) ? { sourceUrl: text(record.sourceUrl) } : {}),
    importedAt: finiteNumber(record.importedAt),
    enabled: bool(record.enabled, true),
    ...(typeof record.enabledUpdatedAt === 'number' && Number.isFinite(record.enabledUpdatedAt)
      ? { enabledUpdatedAt: record.enabledUpdatedAt }
      : {}),
    sources,
    isBuiltin: false,
    ...(typeof record.sortOrder === 'number' && Number.isFinite(record.sortOrder)
      ? { sortOrder: record.sortOrder }
      : {}),
  };
}

function parseEncryptedUserVars(raw: unknown): { iv: string; data: string } | null {
  const record = asRawRecord(raw);
  if (!record) return null;
  const iv = text(record.iv);
  const data = text(record.data);
  return iv && data ? { iv, data } : null;
}

function parseUserVars(raw: unknown): Record<string, string> | null {
  const record = asRawRecord(raw);
  if (!record) return null;
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string') vars[key] = value;
  }
  return vars;
}

export function createPluginsDomainAdapters(deps: PluginsV3Deps): {
  plugins: SyncV3DomainAdapter;
  subscriptions: SyncV3DomainAdapter;
} {
  const pluginsAdapter: SyncV3DomainAdapter = {
    domain: 'plugins',
    syncDeletes: true,
    async collect(baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      await loadPlugins();
      const userId = deps.getUserId();
      const records: Record<string, unknown> = {};
      for (const plugin of getStoredPlugins()) {
        if (plugin.isBuiltin) continue;
        const previous = asRawRecord(baseline[plugin.id]?.payload);
        const isLinkOnly = pluginHasHttpSource(plugin);
        const script = isLinkOnly ? '' : (await getPluginScript(plugin.id)) || '';
        const userVars = getPluginUserVariableValues(plugin.id);
        const payload: Record<string, unknown> = {
          ...plugin,
          script: isLinkOnly ? '' : encodeBase64(script),
          scriptEncoded: !isLinkOnly,
        };
        const varsHash = await pluginContentHash(script, userVars);
        const hasVars = Object.keys(userVars).length > 0;
        const previousEncrypted = parseEncryptedUserVars(previous?.userVariablesEncrypted);
        if (hasVars && userId && (!previousEncrypted || previous?.syncUserVarsHash !== varsHash)) {
          try {
            payload.userVariablesEncrypted = await encryptUserVars(userId, userVars);
            payload.syncUserVarsHash = varsHash;
          } catch {
            if (previousEncrypted) payload.userVariablesEncrypted = previousEncrypted;
          }
        } else if (previousEncrypted) {
          // 本地用户变量为空/未变时沿用基线密文，避免随机 IV 造成每条周期重复 upsert。
          payload.userVariablesEncrypted = previousEncrypted;
          if (typeof previous?.syncUserVarsHash === 'string') {
            payload.syncUserVarsHash = previous.syncUserVarsHash;
          }
        }
        records[plugin.id] = payload;
      }
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      const userId = deps.getUserId();
      for (const record of [...records].sort((a, b) => a.seq - b.seq)) {
        if (record.deleted) {
          removePluginSource(record.record_id);
          continue;
        }
        const payload = asRawRecord(record.payload);
        if (!payload) continue;
        const source = parsePluginSource(payload, record.record_id);
        if (!source) continue;
        const scriptEncoded = bool(payload.scriptEncoded);
        let script = text(payload.script);
        if (scriptEncoded) script = decodeBase64(script);
        if (!script.trim()) {
          const srcUrl = source.sourceUrl || source.filePath;
          if (/^https?:\/\//i.test(srcUrl)) script = await fetchScriptFromUrl(srcUrl);
        }
        if (!script.trim()) continue;
        const ok = await restorePluginFromSync(source, script);
        if (!ok) continue;
        const encrypted = parseEncryptedUserVars(payload.userVariablesEncrypted);
        if (encrypted && userId) {
          const values = await decryptUserVars(userId, encrypted);
          const cleaned = parseUserVars(values);
          if (cleaned) setPluginUserVariableValues(source.id, cleaned);
        }
      }
    },
    async pruneMissing(activeIds: ReadonlySet<string>): Promise<void> {
      for (const plugin of getStoredPlugins()) {
        if (plugin.isBuiltin || activeIds.has(plugin.id)) continue;
        removePluginSource(plugin.id);
      }
    },
  };

  const subscriptionsAdapter: SyncV3DomainAdapter = {
    domain: 'subscriptions',
    syncDeletes: true,
    async collect(): Promise<Record<string, unknown>> {
      const records: Record<string, unknown> = {};
      for (const sub of getSubscriptions()) {
        if (!sub.url) continue;
        records[subscriptionRecordId(sub.url)] = {
          id: sub.id,
          name: sub.name,
          url: sub.url,
          addedAt: sub.addedAt,
        };
      }
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      for (const record of [...records].sort((a, b) => a.seq - b.seq)) {
        const localSubs = getSubscriptions();
        if (record.deleted) {
          const victims = localSubs
            .filter((sub) => subscriptionRecordId(sub.url) === record.record_id)
            .map((sub) => sub.url);
          if (victims.length > 0) removeSubscriptionsByUrls(victims);
          continue;
        }
        const payload = asRawRecord(record.payload);
        const url = text(payload?.url).trim();
        if (!url) continue;
        const existing = localSubs.find((sub) => sub.url === url);
        if (existing) {
          updateSubscription(existing.id, { name: text(payload?.name) || existing.name, url });
        } else {
          addSubscription({ name: text(payload?.name), url });
        }
      }
    },
    async pruneMissing(activeIds: ReadonlySet<string>): Promise<void> {
      const victims = getSubscriptions()
        .filter((sub) => sub.url && !activeIds.has(subscriptionRecordId(sub.url)))
        .map((sub) => sub.url);
      if (victims.length > 0) removeSubscriptionsByUrls(victims);
    },
  };

  return { plugins: pluginsAdapter, subscriptions: subscriptionsAdapter };
}
