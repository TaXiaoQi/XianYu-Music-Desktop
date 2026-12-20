import type { PluginSource, PluginSubscription } from '../../types';
import { pluginApi } from '../tauri/pluginApi';
import { fetchWithTimeout } from './pluginFetch';
import { signedRequest } from '../auth/authService';
import {
  getDownloadSkipSubUrls,
  isPluginSynced,
} from './pluginSyncState';
import {
  readPluginIdAliases,
  writePluginIdAliases,
} from './pluginEngineBase';
import { errorText } from '../tauri/invoke';
import { asRawRecord, pluginErrorText } from './pluginRawData';

const PLUGIN_SUBSCRIPTIONS_KEY = 'xianyu_plugin_subscriptions';

export interface SubscriptionInstallResult {
  successCount: number;
  failCount: number;
  names: string[];
  errors: string[];
}

export interface PluginSubscriptionServiceDeps {
  loadPluginFromScript: (script: string, filePath: string) => Promise<PluginSource | null>;
  addPluginSource: (source: PluginSource) => void;
  getStoredPlugins: () => PluginSource[];
  // Core 优先（compareVersionsCoreFirst）或本地同步实现均可；同步实现仅作
  // 测试注入用，运行时经 pluginEngineStore 注入 Core 优先异步版本。
  compareVersions: (a: string, b: string) => number | Promise<number>;
  removePluginSource: (id: string) => void;
  getPluginUserVariableValues: (id: string) => Record<string, string>;
  setPluginUserVariableValues: (id: string, values: Record<string, string>) => void;
  deleteCloudPlugins?: (ids: string[]) => Promise<unknown>;
}

export const createPluginSubscriptionService = ({
  loadPluginFromScript,
  addPluginSource,
  getStoredPlugins,
  compareVersions,
  removePluginSource,
  getPluginUserVariableValues,
  setPluginUserVariableValues,
  deleteCloudPlugins,
}: PluginSubscriptionServiceDeps) => {
  const getSubscriptions = (): PluginSubscription[] => {
    try {
      const raw = localStorage.getItem(PLUGIN_SUBSCRIPTIONS_KEY);
      if (!raw) return [];
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };

  const saveSubscriptions = (list: PluginSubscription[]): void => {
    try {
      localStorage.setItem(PLUGIN_SUBSCRIPTIONS_KEY, JSON.stringify(list));
    } catch { /* ignore */ }
  };

  // .js/.json 后缀之外，放行 Baka V2 订阅端点（/bakav2?key=...，无后缀）
  const isValidSubscriptionUrl = (url: string): boolean => {
    const trimmed = url.trim();
    return /^https?:\/\/.+\.(js|json)(\?.*)?$/i.test(trimmed)
      || /^https?:\/\/[^\s]+\/bakav2(\?.*)?$/i.test(trimmed);
  };

  const genSubscriptionId = (): string => (
    `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  );

  const addSubscription = (input: { name: string; url: string }): PluginSubscription | null => {
    const url = input.url.trim();
    if (!isValidSubscriptionUrl(url)) return null;

    const list = getSubscriptions();
    if (list.some(s => s.url === url)) return null;

    let name = input.name.trim();
    if (!name) {
      try {
        const u = new URL(url);
        const lastSeg = u.pathname.split('/').pop() || '';
        name = u.hostname + (lastSeg ? `/${lastSeg}` : '');
      } catch {
        name = url;
      }
    }

    const sub: PluginSubscription = {
      id: genSubscriptionId(),
      name,
      url,
      addedAt: Date.now(),
    };
    list.push(sub);
    saveSubscriptions(list);
    return sub;
  };

  const updateSubscription = (
    id: string,
    updates: Partial<Pick<PluginSubscription, 'name' | 'url' | 'lastSyncAt' | 'lastSyncStatus' | 'lastSyncMessage' | 'lastSyncCount'>>,
  ): void => {
    const list = getSubscriptions();
    const idx = list.findIndex(s => s.id === id);
    if (idx < 0) return;
    if (updates.url !== undefined && !isValidSubscriptionUrl(updates.url)) return;
    list[idx] = { ...list[idx], ...updates };
    saveSubscriptions(list);
  };

  const removeSubscription = (id: string): void => {
    saveSubscriptions(getSubscriptions().filter(s => s.id !== id));
  };

  /** 按 url 批量移除（删除广播裁剪用：账本以 url 为标识）。 */
  const removeSubscriptionsByUrls = (urls: string[]): void => {
    const rm = new Set(urls.map(u => u.trim()).filter(Boolean));
    if (rm.size === 0) return;
    const list = getSubscriptions();
    const next = list.filter(s => !rm.has(s.url));
    if (next.length !== list.length) saveSubscriptions(next);
  };

  const mergeSubscriptionsFromCloud = (
    cloud: Array<{ url?: unknown; name?: unknown; id?: unknown; addedAt?: unknown }>,
  ): number => {
    const list = getSubscriptions();
    const knownUrls = new Set(list.map(s => s.url));
    let added = 0;
    // 「仅删本地」墓碑中的订阅 URL 不参与合并（本机删除时云端删除失败留下的）
    const skipUrls = getDownloadSkipSubUrls();
    for (const raw of cloud) {
      const url = typeof raw.url === 'string' ? raw.url.trim() : '';
      if (!url || knownUrls.has(url) || skipUrls.has(url)) continue;
      let name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '';
      if (!name) {
        try {
          const u = new URL(url);
          const lastSeg = u.pathname.split('/').pop() || '';
          name = u.hostname + (lastSeg ? `/${lastSeg}` : '');
        } catch {
          name = url;
        }
      }
      list.push({
        id: typeof raw.id === 'string' && raw.id ? raw.id : genSubscriptionId(),
        name,
        url,
        addedAt: typeof raw.addedAt === 'number' ? raw.addedAt : Date.now(),
      });
      knownUrls.add(url);
      added++;
    }
    if (added > 0) saveSubscriptions(list);
    return added;
  };

  const fetchSubscriptionContent = async (url: string): Promise<string> => {
    let content = '';
    try {
      const resp = await fetchWithTimeout(url, 15000);
      if (resp.ok) content = await resp.text();
    } catch { /* ignore, try Tauri backend */ }
    if (!content) {
      try {
        content = await pluginApi.fetchPluginUrl(url);
      } catch { /* ignore */ }
    }
    return content || '';
  };

  const installSinglePluginScript = async (
    script: string,
    filePath: string,
    skipVersionCheck: boolean,
  ): Promise<{ ok: boolean; name?: string; error?: string }> => {
    const source = await loadPluginFromScript(script, filePath);
    if (!source) {
      return { ok: false, error: '插件加载失败' };
    }

    const existing = skipVersionCheck ? undefined : getStoredPlugins().find(p => p.name === source.name);
    // 同名替换护栏只在格式相同时按版本号比较：订阅源跨格式迁移
    // （如 MusicFree 兼容脚本 → Baka V2 首行标记脚本）会重置版本号，
    // 若照搬比较（v1.3.5 > v1.0.7）旧格式插件将永远无法被替换
    if (existing
      && existing.format === source.format
      && (await compareVersions(source.version, existing.version)) <= 0) {
      return { ok: false, error: `已存在 v${existing.version}，新版本未更高，已跳过` };
    }

    // 同名但 id 变更（格式迁移或脚本重写）：迁移旧记录，防重复卡片与失联引用；
    // 与 performPluginUpdate 的换 id 流程保持一致（别名表/用户变量/云端记账）
    if (existing && existing.id !== source.id) {
      const aliases = { ...readPluginIdAliases() };
      for (const [k, v] of Object.entries(aliases)) {
        if (v === existing.id) delete aliases[k];
      }
      aliases[existing.id] = source.id;
      writePluginIdAliases(aliases);
      const oldUserVars = getPluginUserVariableValues(existing.id);
      const wasSynced = isPluginSynced(existing.id);
      removePluginSource(existing.id);
      if (wasSynced) await deleteCloudPlugins?.([existing.id]);
      if (Object.keys(oldUserVars).length > 0) {
        setPluginUserVariableValues(source.id, oldUserVars);
      }
    }

    addPluginSource(source);
    return { ok: true, name: source.name };
  };

  /**
   * 解析 Baka V2 订阅清单（/bakav2?key=... 返回的 JSON）。
   * 清单形状以服务端为准，这里做宽容解析：在常见键（plugins/plugin/packages/
   * items/providers/platforms/data 或顶层数组）中找包项数组；包项带 url 直接用，
   * 否则取 p/platform/platformKey/package 拼 <订阅URL>&p=<平台>。
   * 非 bakav2 形状返回空数组，交回通用 plugins[].url 链路。
   */
  const parseBakav2Subscription = (
    json: unknown,
    subUrl: string,
  ): Array<{ url: string; p: string; name?: string; version?: string }> => {
    const isBakav2Url = /\/bakav2(\?|$)/i.test(subUrl.trim());
    let list: unknown[] | null = null;
    if (Array.isArray(json)) {
      list = json;
    } else {
      const record = asRawRecord(json);
      if (record) {
        for (const key of ['plugins', 'plugin', 'packages', 'items', 'providers', 'platforms', 'data']) {
          const value = record[key];
          if (Array.isArray(value) && value.length > 0) {
            list = value;
            break;
          }
        }
      }
    }
    if (!list || list.length === 0) return [];

    const joinP = (p: string): string => {
      const base = subUrl.trim();
      return base + (base.includes('?') ? '&' : '?') + 'p=' + encodeURIComponent(p);
    };

    const out: Array<{ url: string; p: string; name?: string; version?: string }> = [];
    for (const item of list) {
      const record = asRawRecord(item);
      if (!record) continue;
      const p = String(record.p ?? record.platform ?? record.platformKey ?? record.package ?? '').trim();
      if (!p) continue;
      const directUrl = typeof record.url === 'string' && record.url.trim()
        ? record.url.trim()
        : (isBakav2Url ? joinP(p) : '');
      if (!directUrl) continue;
      out.push({
        url: directUrl,
        p,
        name: typeof record.name === 'string' && record.name.trim() ? record.name.trim() : undefined,
        version: typeof record.version === 'string' ? record.version : undefined,
      });
    }
    return out;
  };

  /**
   * 服务端解析订阅清单（plugin_subscription_resolve）：bakav2 拼包、
   * 跨格式迁移豁免判定交由服务端单点实现。返回 items 非空（或 bakav2
   * 端点）时按服务端清单逐包安装；失败（code 502/429、离线、超时）或
   * 空清单（单脚本订阅等本地特有形状）时回退本地实现，返回 null 表示
   * 「未命中服务端路径，走 fallback」。
   */
  const resolveSubscriptionViaServer = async (
    url: string,
    options: { onPluginProgress?: (done: number, total: number, name?: string) => void; skipVersionCheck: boolean },
  ): Promise<SubscriptionInstallResult | null> => {
    let data: { isBakav2?: boolean; items?: Array<{ url?: unknown; name?: unknown; version?: unknown; platform?: unknown; format?: unknown; apiVersion?: unknown }> };
    try {
      data = await signedRequest('plugin_subscription_resolve', { url }, { timeoutMs: 20000 });
    } catch {
      // 服务端失败或离线 → 本地 fallback
      return null;
    }
    const items = Array.isArray(data?.items) ? data.items : [];
    const usable = items.filter(it => it && typeof it.url === 'string' && it.url.trim());
    // 空清单且非 bakav2：可能是单脚本订阅（服务端不展开），交回本地实现
    if (usable.length === 0 && !data?.isBakav2) return null;

    const result: SubscriptionInstallResult = { successCount: 0, failCount: 0, names: [], errors: [] };
    const total = usable.length;
    let done = 0;
    for (const item of usable) {
      const label = (typeof item.name === 'string' && item.name.trim()) || String(item.platform ?? item.url);
      try {
        options.onPluginProgress?.(done, total, label);
        const script = await fetchSubscriptionContent(String(item.url));
        if (!script || !script.trim()) {
          result.failCount++;
          result.errors.push(`${label}: 获取脚本失败`);
          continue;
        }
        const r = await installSinglePluginScript(script, String(item.url), options.skipVersionCheck);
        if (r.ok) {
          result.successCount++;
          result.names.push(r.name || label);
        } else {
          result.failCount++;
          result.errors.push(`${label}: ${r.error}`);
        }
      } catch (e: unknown) {
        result.failCount++;
        result.errors.push(`${label}: ${pluginErrorText(e)}`);
      } finally {
        done++;
        options.onPluginProgress?.(done, total);
      }
    }
    return result;
  };

  const installFromSubscriptionUrl = async (
    url: string,
    options: {
      skipVersionCheck?: boolean;
      onPluginProgress?: (done: number, total: number, name?: string) => void;
    } = {},
  ): Promise<SubscriptionInstallResult> => {
    const result: SubscriptionInstallResult = { successCount: 0, failCount: 0, names: [], errors: [] };
    const skipVersionCheck = !!options.skipVersionCheck;

    // 服务端优先：清单解析/bakav2 拼包/跨格式迁移豁免单点化；失败回退本地
    const serverResult = await resolveSubscriptionViaServer(url, {
      onPluginProgress: options.onPluginProgress,
      skipVersionCheck,
    });
    if (serverResult) return serverResult;

    const content = await fetchSubscriptionContent(url);
    if (!content || !content.trim()) {
      result.failCount = 1;
      result.errors.push('获取订阅内容失败，请检查 URL');
      return result;
    }

    const trimmed = content.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const json = JSON.parse(trimmed);
        // Baka V2 订阅清单（/bakav2?key=...）：包项可能不带 url，只有平台参数
        // （p/platform/package），按 <订阅URL>&p=<平台> 拼出各平台包地址
        const bakav2Items = parseBakav2Subscription(json, url);
        if (bakav2Items.length > 0) {
          const total = bakav2Items.length;
          let done = 0;
          for (const item of bakav2Items) {
            try {
              options.onPluginProgress?.(done, total, item.name);
              const script = await fetchSubscriptionContent(item.url);
              if (!script || !script.trim()) {
                result.failCount++;
                result.errors.push(`${item.name || item.p}: 获取脚本失败`);
                continue;
              }
              const r = await installSinglePluginScript(script, item.url, skipVersionCheck);
              if (r.ok) {
                result.successCount++;
                result.names.push(r.name || item.name || '');
              } else {
                result.failCount++;
                result.errors.push(`${item.name || item.p}: ${r.error}`);
              }
            } catch (e: unknown) {
              result.failCount++;
              result.errors.push(`${item.name || item.p}: ${pluginErrorText(e)}`);
            } finally {
              done++;
              options.onPluginProgress?.(done, total);
            }
          }
          return result;
        }

        const jsonRecord = asRawRecord(json);
        const pluginList: unknown = Array.isArray(json) ? json : (jsonRecord?.plugins ?? jsonRecord?.plugin ?? null);
        const firstPlugin = Array.isArray(pluginList) && pluginList.length > 0 ? asRawRecord(pluginList[0]) : null;
        if (firstPlugin && typeof firstPlugin.url === 'string' && firstPlugin.url) {
          const validList = (pluginList as unknown[])
            .map((value) => {
              const record = asRawRecord(value);
              if (!record || typeof record.url !== 'string' || !record.url) return null;
              return {
                url: record.url,
                name: typeof record.name === 'string' ? record.name : undefined,
              };
            })
            .filter((item): item is { url: string; name: string | undefined } => !!item);
          const total = validList.length;

          const CONCURRENCY = 5;
          let done = 0;
          const outcomes: Array<{ ok: boolean; name?: string; error?: string }> = new Array(total);
          for (let startIdx = 0; startIdx < total; startIdx += CONCURRENCY) {
            const batchIdx = validList
              .slice(startIdx, startIdx + CONCURRENCY)
              .map((item, inner: number) => ({ item, globalIdx: startIdx + inner }));
            await Promise.all(batchIdx.map(async ({ item, globalIdx }) => {
              try {
                options.onPluginProgress?.(done, total, item.name);
                const script = await fetchSubscriptionContent(item.url);
                if (!script || !script.trim()) {
                  outcomes[globalIdx] = { ok: false, error: `${item.name || item.url}: 获取脚本失败` };
                  return;
                }
                const r = await installSinglePluginScript(script, item.url, skipVersionCheck);
                outcomes[globalIdx] = r.ok
                  ? { ok: true, name: r.name || item.name || '' }
                  : { ok: false, error: `${item.name || item.url}: ${r.error}` };
              } catch (e: unknown) {
                outcomes[globalIdx] = { ok: false, error: `${item.name || item.url}: ${pluginErrorText(e)}` };
              } finally {
                done++;
                options.onPluginProgress?.(done, total);
              }
            }));
          }

          let processed = 0;
          for (const res of outcomes) {
            processed++;
            if (res.ok) {
              result.successCount++;
              result.names.push(res.name || '');
            } else {
              result.failCount++;
              result.errors.push(res.error || '安装失败');
            }
          }
          options.onPluginProgress?.(processed, total);
          return result;
        }
      } catch { /* 不是有效 JSON，当作单插件脚本处理 */ }
    }

    const r = await installSinglePluginScript(content, url, skipVersionCheck);
    if (r.ok) {
      result.successCount = 1;
      result.names.push(r.name || '');
    } else {
      result.failCount = 1;
      result.errors.push(r.error || '插件加载失败');
    }
    return result;
  };

  const installAllSubscriptions = async (
    onProgress?: (index: number, total: number, sub: PluginSubscription, result: SubscriptionInstallResult) => void,
    isCancelled?: () => boolean,
  ): Promise<{ totalSubs: number; totalInstalled: number; failedSubs: number }> => {
    const subs = getSubscriptions();
    const summary = { totalSubs: subs.length, totalInstalled: 0, failedSubs: 0 };

    for (let i = 0; i < subs.length; i++) {
      if (isCancelled?.()) break;
      const sub = subs[i];
      let result: SubscriptionInstallResult;
      try {
        result = await installFromSubscriptionUrl(sub.url);
      } catch (e: unknown) {
        result = { successCount: 0, failCount: 1, names: [], errors: [errorText(e)] };
      }

      const status: PluginSubscription['lastSyncStatus'] =
        result.failCount === 0 ? 'success' : (result.successCount > 0 ? 'partial' : 'failed');
      updateSubscription(sub.id, {
        lastSyncAt: Date.now(),
        lastSyncStatus: status,
        lastSyncMessage: result.errors[0] || `成功安装 ${result.successCount} 个插件`,
        lastSyncCount: result.successCount,
      });

      summary.totalInstalled += result.successCount;
      if (result.successCount === 0) summary.failedSubs++;

      onProgress?.(i, subs.length, sub, result);
    }

    return summary;
  };

  return {
    getSubscriptions,
    isValidSubscriptionUrl,
    addSubscription,
    updateSubscription,
    removeSubscription,
    removeSubscriptionsByUrls,
    mergeSubscriptionsFromCloud,
    installSinglePluginScript,
    installFromSubscriptionUrl,
    installAllSubscriptions,
  };
};
