import type { PluginSource } from '../../types';
import { hostSha256Hex } from '../tauri/hostCryptoApi';
import { fetchWithTimeout } from './pluginFetch';
import { signedRequest } from '../auth/authService';
import {
  compareVersionsCoreFirst,
  extractMusicFreeVersionCoreFirst,
  extractMusicFreeSrcUrlCoreFirst,
} from './pluginUpdateVersion';
import type { PluginUpdateCheckResult, PluginUpdateServiceDeps } from './pluginUpdateTypes';
import { asRawRecord } from './pluginRawData';
import { parseLxScriptInfoViaCore } from '../tauri/corePluginApi';
import { errorMessageText } from '../../utils/errorMessage';

export function createPluginUpdateChecker(deps: PluginUpdateServiceDeps) {
  const {
    getSubscriptions,
    ensurePluginInstance,
    parseLxScriptInfo,
    pluginApi,
    getStoredPlugins,
    updatePluginSource,
    log,
  } = deps;

  const parseLxScriptInfoCoreFirst = async (
    script: string,
  ): Promise<ReturnType<PluginUpdateServiceDeps['parseLxScriptInfo']>> => {
    try {
      return await parseLxScriptInfoViaCore(script);
    } catch { /* Core 不可用（测试/旧版本）→ 本地 fallback */ }
    return parseLxScriptInfo(script);
  };

  const fetchPluginScript = async (url: string): Promise<string | null> => {
    try {
      const resp = await fetchWithTimeout(url, 10000);
      if (resp.ok) return await resp.text();
    } catch { /* ignore */ }
    try {
      return await pluginApi.fetchPluginUrl(url);
    } catch { /* ignore */ }
    return null;
  };

  const parseSubscriptionItems = (content: string, subUrl?: string): Array<{ url: string; version?: string; name?: string; apiVersion?: number }> => {
    try {
      const json: unknown = JSON.parse(content);
      const root = asRawRecord(json);
      const list = Array.isArray(json)
        ? json
        : (root && [root.plugins, root.plugin, root.packages, root.items, root.providers, root.platforms, root.sources].find(Array.isArray) || []);
      if (!Array.isArray(list)) return [];
      const isBakav2Url = !!subUrl && /\/bakav2(\?|$)/i.test(subUrl.trim());
      const joinP = (p: string): string => {
        const base = (subUrl || '').trim();
        return base + (base.includes('?') ? '&' : '?') + 'p=' + encodeURIComponent(p);
      };
      const readApiVersion = (it: Record<string, unknown>): number | undefined => (
        typeof it.apiVersion === 'number' ? it.apiVersion : undefined
      );
      const out: Array<{ url: string; version?: string; name?: string; apiVersion?: number }> = [];
      for (const value of list) {
        const it = asRawRecord(value);
        if (!it) continue;
        const p = String(it.p ?? it.platform ?? it.platformKey ?? it.package ?? '').trim();
        if (p && !it.url && isBakav2Url) {
          out.push({
            url: joinP(p),
            version: typeof it.version === 'string' ? it.version.trim() : undefined,
            name: typeof it.name === 'string' ? it.name : undefined,
            apiVersion: readApiVersion(it),
          });
          continue;
        }
        if (typeof it.url === 'string' && it.url.trim()) {
          out.push({
            url: it.url.trim(),
            version: typeof it.version === 'string' ? it.version.trim() : undefined,
            name: typeof it.name === 'string' ? it.name : undefined,
            apiVersion: readApiVersion(it),
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  const subscriptionContentCache = new Map<string, { at: number; items: Array<{ url: string; version?: string; name?: string; apiVersion?: number }> }>();
  const subscriptionFetchInFlight = new Map<string, Promise<{ at: number; items: Array<{ url: string; version?: string; name?: string; apiVersion?: number }> }>>();
  const SUB_CACHE_TTL_MS = 5 * 60_000;

  const getSubscriptionItems = async (subUrl: string) => {
    const cached = subscriptionContentCache.get(subUrl);
    if (cached && Date.now() - cached.at <= SUB_CACHE_TTL_MS) return cached;

    let inFlight = subscriptionFetchInFlight.get(subUrl);
    if (!inFlight) {
      inFlight = (async () => {
        const content = await fetchPluginScript(subUrl);
        return { at: Date.now(), items: content ? parseSubscriptionItems(content, subUrl) : [] };
      })();
      subscriptionFetchInFlight.set(subUrl, inFlight);
    }
    try {
      const entry = await inFlight;
      subscriptionContentCache.set(subUrl, entry);
      return entry;
    } finally {
      subscriptionFetchInFlight.delete(subUrl);
    }
  };

  const stripUrlQuery = (u: string) => {
    try { return new URL(u).origin + new URL(u).pathname; } catch { return u; }
  };
  const matchSubscriptionItem = (
    item: { url: string; name?: string; platform?: string },
    filePath: string,
    pluginName: string,
  ): boolean => {
    // 优先精确 URL（含 &p= 平台段）；再按插件名精确匹配；
    // 去 query 相等只作最后兜底——baka 清单里同 base 的 5 个平台条目
    // 去 query 后都等于订阅链接，裸用它会让所有插件命中第一条（跨平台串包）。
    if (item.url === filePath) return true;
    if (pluginName && item.name && item.name.trim() === pluginName.trim()) return true;
    if (stripUrlQuery(item.url) !== '' && stripUrlQuery(item.url) === stripUrlQuery(filePath)) return true;
    return false;
  };

  const findSubscriptionPlugin = async (filePath: string, pluginName: string) => {
    if (!filePath || !filePath.startsWith('http')) return null;
    for (const sub of getSubscriptions()) {
      if (!sub?.url) continue;
      const entry = await getSubscriptionItems(sub.url);
      const hit = entry.items.find(it => matchSubscriptionItem(it, filePath, pluginName));
      if (hit) return { ...hit, subscriptionUrl: sub.url };
    }
    return null;
  };

  // 订阅源跨格式迁移（如 MusicFree 兼容脚本 → apiVersion:2 的 Baka V2）：
  // 服务端版本号会重置（v1.0.x < 已装的 mf v1.3.x），纯版本比较会永久跳过，
  // 清单声明的目标格式与已装格式不同时直接视为有更新
  const isFormatMigration = (
    item: { apiVersion?: number },
    source: PluginSource,
  ): boolean => (item.apiVersion ?? 0) >= 2 && source.format !== 'baka';

  const checkPluginUpdate = async (source: PluginSource): Promise<PluginUpdateCheckResult | null> => {
    let updateUrl: string | undefined;

    const subPlugin = await findSubscriptionPlugin(source.filePath, source.name);
    if (subPlugin && subPlugin.version) {
      const hasUpdate = isFormatMigration(subPlugin, source)
        || (await compareVersionsCoreFirst(subPlugin.version, source.version)) > 0;
      log(`[checkPluginUpdate] ${source.name} 订阅源(${subPlugin.subscriptionUrl}) 当前=${source.version} 远程=${subPlugin.version} 格式迁移=${isFormatMigration(subPlugin, source)} 有更新=${hasUpdate}`);
      if (!hasUpdate) {
        return {
          hasUpdate: false,
          currentVersion: source.version,
          newVersion: subPlugin.version,
          newScript: null,
          updateUrl: subPlugin.url,
        };
      }
      const newScript = await fetchPluginScript(subPlugin.url);
      if (newScript) {
        return {
          hasUpdate: true,
          currentVersion: source.version,
          newVersion: subPlugin.version,
          newScript,
          updateUrl: subPlugin.url,
        };
      }
      log(`[checkPluginUpdate] ${source.name} 订阅声明新版本但下载新脚本失败`);
    }

    if (source.format === 'musicfree' || source.format === 'baka') {
      const inst = await ensurePluginInstance(source);
      const instanceSrcUrl = typeof inst?.instance?.srcUrl === 'string' ? inst.instance.srcUrl : undefined;

      if (instanceSrcUrl) {
        updateUrl = instanceSrcUrl;
      } else if (source.filePath.startsWith('http')) {
        updateUrl = source.filePath;
      }

      if (!updateUrl) {
        let script = '';
        try {
          if (source.filePath.startsWith('http')) {
            script = await fetchPluginScript(source.filePath) || '';
          } else if (source.filePath) {
            script = await pluginApi.readPluginFile(source.filePath);
          }
        } catch { /* ignore */ }
        if (script) {
          updateUrl = await extractMusicFreeSrcUrlCoreFirst(script) || undefined;
        }
      }
    } else if (source.format === 'anime') {
      // anime 插件的分发地址即订阅条目 URL（meta.update 同源），直接以 filePath 作为更新源
      if (source.filePath.startsWith('http')) {
        updateUrl = source.filePath;
      }
    } else if (source.format === 'lx') {
      if (source.filePath.startsWith('http')) {
        updateUrl = source.filePath;
      } else {
        let script = '';
        try {
          if (source.filePath) script = await pluginApi.readPluginFile(source.filePath);
        } catch { /* ignore */ }
        if (script) {
          const info = await parseLxScriptInfoCoreFirst(script);
          if (info.homepage) updateUrl = info.homepage;
        }
      }
    }

    if (!updateUrl) {
      log(`[checkPluginUpdate] ${source.name} 无可用更新源`);
      return null;
    }

    log(`[checkPluginUpdate] ${source.name} 检查更新: ${updateUrl}`);
    const newScript = await fetchPluginScript(updateUrl);
    if (!newScript) {
      log(`[checkPluginUpdate] ${source.name} 获取脚本失败`);
      return null;
    }

    if (source.id && /^[a-f0-9]{16,}$/i.test(source.id)) {
      const newHash = await hostSha256Hex(newScript);
      const idLower = source.id.toLowerCase();
      if (newHash === idLower) {
        log(`[checkPluginUpdate] ${source.name} 脚本哈希一致 (hash=${newHash.substring(0, 16)}...)，无更新`);
        return {
          hasUpdate: false,
          currentVersion: source.version,
          newVersion: source.version,
          newScript: null,
          updateUrl,
        };
      }
      log(`[checkPluginUpdate] ${source.name} 脚本哈希不同: 当前=${idLower.substring(0, 16)}... 远程=${newHash.substring(0, 16)}...，继续版本比较`);
    }

    let newVersion = '';
    if (source.format === 'musicfree' || source.format === 'baka' || source.format === 'anime') {
      // anime 的 meta.version 同样命中 `version: "x.y.z"` 提取规则
      newVersion = await extractMusicFreeVersionCoreFirst(newScript) || '';
    } else if (source.format === 'lx') {
      const info = await parseLxScriptInfoCoreFirst(newScript);
      newVersion = info.version;
    }

    if (!newVersion) {
      log(`[checkPluginUpdate] ${source.name} 无法从新脚本提取版本号`);
      return null;
    }

    const hasUpdate = (await compareVersionsCoreFirst(newVersion, source.version)) > 0;
    log(`[checkPluginUpdate] ${source.name}: 当前=${source.version}, 远程=${newVersion}, 有更新=${hasUpdate}`);

    return {
      hasUpdate,
      currentVersion: source.version,
      newVersion,
      newScript: hasUpdate ? newScript : null,
      updateUrl,
    };
  };

  // 桌面端 PluginFormat → 服务端 plugin_update_check 的 format 取值
  // （服务端 baka v2 记作 baka_v2）
  const toServerFormat = (format: string): string => (
    format === 'baka' ? 'baka_v2' : format
  );

  /**
   * 服务端批量更新检查（plugin_update_check，单批≤50）：抓取、格式判定、
   * baka_v2 格式迁移豁免、版本比较全部单点化在服务端。服务端失败或离线
   * 时整体回退本地实现。hasUpdate=true 的条目仍需本地下载新脚本
   * （服务端只给 updateUrl），下载失败时该插件回落本地逐个检查。
   */
  const checkAllPluginUpdatesViaServer = async (
    plugins: PluginSource[],
    results: Map<string, PluginUpdateCheckResult>,
  ): Promise<boolean> => {
    if (plugins.length === 0) return true;
    const CHUNK = 50;
    const serverResults = new Map<string, { hasUpdate: boolean; newVersion: string; updateUrl: string }>();
    try {
      for (let i = 0; i < plugins.length; i += CHUNK) {
        const chunk = plugins.slice(i, i + CHUNK);
        const data = await signedRequest<{ results: Array<{ id: string; hasUpdate: boolean; newVersion?: string; updateUrl?: string }> }>(
          'plugin_update_check',
          {
            plugins: chunk.map(source => ({
              id: source.id,
              name: source.name,
              version: source.version,
              format: toServerFormat(source.format),
              // 订阅装成的插件 filePath 即订阅条目 URL；转正插件带 sourceUrl
              srcUrl: source.sourceUrl || (source.filePath.startsWith('http') ? source.filePath : ''),
            })),
          },
          { timeoutMs: 30000 },
        );
        for (const r of (Array.isArray(data?.results) ? data.results : [])) {
          if (r && typeof r.id === 'string') {
            serverResults.set(r.id, {
              hasUpdate: !!r.hasUpdate,
              newVersion: typeof r.newVersion === 'string' ? r.newVersion : '',
              updateUrl: typeof r.updateUrl === 'string' ? r.updateUrl : '',
            });
          }
        }
      }
    } catch (e: unknown) {
      log(`[checkAllPluginUpdates] 服务端批量更新检查失败，回退本地实现: ${errorMessageText(e)}`);
      return false;
    }

    const fallbackToLocal: PluginSource[] = [];
    for (const source of plugins) {
      const r = serverResults.get(source.id);
      if (!r) { fallbackToLocal.push(source); continue; }
      if (!r.hasUpdate) {
        results.set(source.id, {
          hasUpdate: false,
          currentVersion: source.version,
          newVersion: r.newVersion || source.version,
          newScript: null,
          updateUrl: r.updateUrl || source.filePath,
        });
        updatePluginSource(source.id, { updateAvailable: false });
        continue;
      }
      // 服务端判定有更新：按 updateUrl 拉新脚本供执行器安装
      const newScript = r.updateUrl ? await fetchPluginScript(r.updateUrl) : null;
      if (newScript) {
        results.set(source.id, {
          hasUpdate: true,
          currentVersion: source.version,
          newVersion: r.newVersion || source.version,
          newScript,
          updateUrl: r.updateUrl,
        });
        updatePluginSource(source.id, { updateAvailable: true });
      } else {
        // 新脚本下载失败：该插件回落本地检查链路
        fallbackToLocal.push(source);
      }
    }
    // 回落本地链路的插件逐个检查（新脚本下载失败 / 服务端无该条结果）
    await Promise.all(fallbackToLocal.map(async (source) => {
      try {
        const result = await checkPluginUpdate(source);
        if (result) {
          results.set(source.id, result);
          updatePluginSource(source.id, { updateAvailable: result.hasUpdate });
        }
      } catch (e: unknown) {
        log(`[checkAllPluginUpdates] ${source.name} 本地回退检查失败: ${errorMessageText(e)}`);
      }
    }));
    return true;
  };

  const checkAllPluginUpdates = async (): Promise<Map<string, PluginUpdateCheckResult>> => {
    const plugins = getStoredPlugins();
    const results = new Map<string, PluginUpdateCheckResult>();

    // 服务端优先：批量检查单点化（bakav2 拼包/跨格式迁移豁免交由服务端）；
    // 服务端失败或离线时整体回退本地实现（保留本地逻辑作 fallback，勿删）
    const serverOk = await checkAllPluginUpdatesViaServer(plugins, results);
    if (serverOk) return results;

    await Promise.allSettled(plugins.map(async (source) => {
      try {
        const result = await checkPluginUpdate(source);
        if (result) {
          results.set(source.id, result);
          updatePluginSource(source.id, { updateAvailable: result.hasUpdate });
        }
      } catch (e: unknown) {
        log(`[checkAllPluginUpdates] ${source.name} 检查失败: ${errorMessageText(e)}`);
      }
    }));

    return results;
  };

  return {
    checkPluginUpdate,
    checkAllPluginUpdates,
  };
}