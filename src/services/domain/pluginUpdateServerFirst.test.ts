import { beforeEach, describe, expect, it, vi } from 'vitest';

// 插件批量更新检查服务端优先（plugin_update_check）回归：
// 服务端成功 → 批量结果驱动（新脚本按 updateUrl 补拉）；
// 服务端失败/离线 → 整体回退本地逐个检查实现。

const signedRequestMock = vi.hoisted(() => vi.fn());
const fetchWithTimeoutMock = vi.hoisted(() => vi.fn());

vi.mock('../auth/authService', () => ({ signedRequest: signedRequestMock }));
vi.mock('./pluginFetch', () => ({ fetchWithTimeout: fetchWithTimeoutMock }));

import { createPluginUpdateChecker } from './pluginUpdateCheck';
import type { PluginSource } from '../../types';

function buildDeps(stored: PluginSource[]) {
  return {
    getSubscriptions: () => [],
    ensurePluginInstance: vi.fn().mockResolvedValue(null),
    parseLxScriptInfo: () => ({ name: '', version: '', author: '', description: '', homepage: '' }),
    pluginApi: { fetchPluginUrl: vi.fn(), readPluginFile: vi.fn() },
    getStoredPlugins: () => stored,
    updatePluginSource: vi.fn(),
    log: () => {},
  };
}

const mfSource: PluginSource = {
  id: 'hash-mf', name: 'MF插件', format: 'musicfree', version: '1.0.0', author: '',
  description: '', filePath: 'https://example.com/mf.js', importedAt: 0, enabled: true, sources: ['x'],
};

beforeEach(() => {
  signedRequestMock.mockReset();
  fetchWithTimeoutMock.mockReset();
});

describe('checkAllPluginUpdates 服务端优先', () => {
  it('服务端判定有更新：按 updateUrl 补拉新脚本，产出可执行更新结果', async () => {
    signedRequestMock.mockResolvedValueOnce({
      results: [{ id: 'hash-mf', hasUpdate: true, newVersion: '2.0.0', updateUrl: 'https://example.com/mf-new.js' }],
    });
    fetchWithTimeoutMock.mockResolvedValue({ ok: true, text: async () => '// new script version: "2.0.0"' });
    const deps = buildDeps([mfSource]);
    const checker = createPluginUpdateChecker(deps as any);
    const results = await checker.checkAllPluginUpdates();
    expect(signedRequestMock).toHaveBeenCalledTimes(1);
    const [action, body] = signedRequestMock.mock.calls[0];
    expect(action).toBe('plugin_update_check');
    expect(body.plugins[0]).toMatchObject({ id: 'hash-mf', name: 'MF插件', version: '1.0.0', format: 'musicfree' });
    const r = results.get('hash-mf');
    expect(r?.hasUpdate).toBe(true);
    expect(r?.newVersion).toBe('2.0.0');
    expect(r?.newScript).toContain('new script');
    expect(deps.updatePluginSource).toHaveBeenCalledWith('hash-mf', { updateAvailable: true });
  });

  it('服务端判定无更新：hasUpdate=false，不拉脚本', async () => {
    signedRequestMock.mockResolvedValueOnce({
      results: [{ id: 'hash-mf', hasUpdate: false, newVersion: '1.0.0', updateUrl: 'https://example.com/mf.js' }],
    });
    const checker = createPluginUpdateChecker(buildDeps([mfSource]) as any);
    const results = await checker.checkAllPluginUpdates();
    expect(results.get('hash-mf')?.hasUpdate).toBe(false);
    expect(fetchWithTimeoutMock).not.toHaveBeenCalled();
  });

  it('服务端失败：整体回退本地检查（走本地订阅/srcUrl 链路）', async () => {
    signedRequestMock.mockRejectedValueOnce(new Error('offline'));
    // 本地链路：无订阅命中 → filePath 即更新源，脚本同版本 → 无更新
    fetchWithTimeoutMock.mockResolvedValue({ ok: true, text: async () => 'version: "1.0.0"' });
    const checker = createPluginUpdateChecker(buildDeps([mfSource]) as any);
    const results = await checker.checkAllPluginUpdates();
    expect(signedRequestMock).toHaveBeenCalledTimes(1);
    const r = results.get('hash-mf');
    expect(r?.hasUpdate).toBe(false);
    expect(r?.newVersion).toBe('1.0.0');
  });
});
