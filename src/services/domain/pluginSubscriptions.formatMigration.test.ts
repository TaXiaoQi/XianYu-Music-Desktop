import { beforeEach, describe, expect, it, vi } from 'vitest';

// node 环境无 localStorage，用内存桩替代（pluginEngineBase 顶层会触达）
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => { store.clear(); },
});

import { createPluginSubscriptionService } from './pluginSubscriptions';
import type { PluginSource } from '../../types';

// 订阅源跨格式迁移（mf 兼容脚本 → baka v2 首行标记脚本）回归：
// 服务端重置版本号（v1.0.x < 已装 mf v1.3.x）时，同名替换护栏不得按
// 版本比较拦截，否则旧格式插件永远无法被替换（#QQ音乐[T] 识别成 mf）。

const mfSource: PluginSource = {
  id: 'hash-mf-old',
  name: 'QQ音乐[T]',
  format: 'musicfree',
  version: '1.3.5',
  author: 'Toskysun',
  description: '',
  filePath: 'https://example.com/qq-old.js',
  importedAt: 0,
  enabled: true,
  sources: ['QQ音乐[T]'],
};

const bakaSource: PluginSource = {
  id: 'hash-baka-new',
  name: 'QQ音乐[T]',
  format: 'baka',
  version: '1.0.7',
  author: 'Toskysun',
  description: '',
  filePath: 'https://example.com/qq-l1.js',
  importedAt: 0,
  enabled: true,
  sources: ['QQ音乐[T]'],
};

function buildService(stored: PluginSource[], loaded: PluginSource | null) {
  const removed: string[] = [];
  const setUserVars = vi.fn();
  const service = createPluginSubscriptionService({
    loadPluginFromScript: vi.fn().mockResolvedValue(loaded),
    addPluginSource: vi.fn(),
    getStoredPlugins: vi.fn().mockReturnValue(stored),
    compareVersions: (a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d !== 0) return d;
      }
      return 0;
    },
    removePluginSource: (id: string) => {
      removed.push(id);
    },
    getPluginUserVariableValues: vi.fn().mockReturnValue({ KEY: 'v' }),
    setPluginUserVariableValues: setUserVars,
  });
  return { service, removed, setUserVars };
}

describe('installSinglePluginScript 跨格式迁移', () => {
  beforeEach(() => {
    store.clear();
  });

  it('格式不同且新版本更低：放行替换（不走版本护栏）', async () => {
    const { service, removed, setUserVars } = buildService([mfSource], bakaSource);
    const r = await service.installSinglePluginScript('// @baka-provider 2\n...', bakaSource.filePath, false);
    expect(r.ok).toBe(true);
    expect(removed).toContain('hash-mf-old');
    // 旧插件的用户变量迁到新 id
    expect(setUserVars).toHaveBeenCalledWith('hash-baka-new', { KEY: 'v' });
  });

  it('格式相同且新版本更低：照旧跳过', async () => {
    const older: PluginSource = { ...mfSource, id: 'hash-mf-new', version: '1.2.0' };
    const { service, removed } = buildService([mfSource], older);
    const r = await service.installSinglePluginScript('...', older.filePath, false);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('已存在 v1.3.5');
    expect(removed).toHaveLength(0);
  });
});
