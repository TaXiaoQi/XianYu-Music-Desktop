import { beforeEach, describe, expect, it, vi } from 'vitest';

// 订阅安装服务端优先（plugin_subscription_resolve）回归：
// 服务端成功 → items 驱动安装（bakav2 拼包交由服务端）；
// 服务端失败/离线 → 回退本地 fetch+解析实现（行为不变）。

const signedRequestMock = vi.hoisted(() => vi.fn());
const fetchWithTimeoutMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/authService', () => ({ signedRequest: signedRequestMock }));
vi.mock('./pluginFetch', () => ({ fetchWithTimeout: fetchWithTimeoutMock }));

import { createPluginSubscriptionService } from './pluginSubscriptions';
import type { PluginSource } from '../../types';

function buildService(loaded: PluginSource | null) {
  return createPluginSubscriptionService({
    loadPluginFromScript: vi.fn().mockResolvedValue(loaded),
    addPluginSource: vi.fn(),
    getStoredPlugins: vi.fn().mockReturnValue([]),
    compareVersions: () => 0,
    removePluginSource: vi.fn(),
    getPluginUserVariableValues: vi.fn().mockReturnValue({}),
    setPluginUserVariableValues: vi.fn(),
  });
}

const loadedSource: PluginSource = {
  id: 'hash-1', name: '测试音源', format: 'baka', version: '1.0.0', author: '',
  description: '', filePath: 'https://example.com/p1', importedAt: 0, enabled: true, sources: ['x'],
};

beforeEach(() => {
  signedRequestMock.mockReset();
  fetchWithTimeoutMock.mockReset();
});

describe('installFromSubscriptionUrl 服务端优先', () => {
  it('服务端返回 items：按服务端清单逐包安装，不走本地清单抓取', async () => {
    signedRequestMock.mockResolvedValueOnce({
      isBakav2: true,
      items: [{ name: '包A', url: 'https://example.com/sub?p=android', platform: 'android' }],
    });
    fetchWithTimeoutMock.mockResolvedValue({ ok: true, text: async () => '// script' });
    const service = buildService(loadedSource);
    const r = await service.installFromSubscriptionUrl('https://example.com/sub');
    expect(signedRequestMock).toHaveBeenCalledWith('plugin_subscription_resolve', { url: 'https://example.com/sub' }, expect.anything());
    expect(r.successCount).toBe(1);
    expect(r.names).toContain('测试音源');
    // 只抓过包脚本，没有抓订阅 URL 本身
    expect(fetchWithTimeoutMock).toHaveBeenCalledTimes(1);
    expect(fetchWithTimeoutMock.mock.calls[0][0]).toBe('https://example.com/sub?p=android');
  });

  it('服务端失败：回退本地实现（抓订阅内容 + bakav2 本地拼包）', async () => {
    signedRequestMock.mockRejectedValueOnce(new Error('offline'));
    fetchWithTimeoutMock.mockImplementation(async (url: string) => ({
      ok: true,
      text: async () => url.includes('/bakav2')
        ? JSON.stringify({ packages: [{ p: 'android', name: '包A' }] })
        : '// script',
    }));
    const service = buildService(loadedSource);
    const r = await service.installFromSubscriptionUrl('https://example.com/bakav2?key=k');
    expect(r.successCount).toBe(1);
    // 本地路径：先抓订阅清单，再抓拼包 URL
    expect(fetchWithTimeoutMock.mock.calls[0][0]).toBe('https://example.com/bakav2?key=k');
    expect(fetchWithTimeoutMock.mock.calls[1][0]).toBe('https://example.com/bakav2?key=k&p=android');
  });

  it('服务端返回空清单且非 bakav2：交回本地（单脚本订阅形状）', async () => {
    signedRequestMock.mockResolvedValueOnce({ isBakav2: false, items: [] });
    fetchWithTimeoutMock.mockResolvedValue({ ok: true, text: async () => '// single script' });
    const service = buildService(loadedSource);
    const r = await service.installFromSubscriptionUrl('https://example.com/single.js');
    expect(r.successCount).toBe(1);
    expect(fetchWithTimeoutMock).toHaveBeenCalledTimes(1);
  });
});
