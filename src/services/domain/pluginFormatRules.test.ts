import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => { store.clear(); },
});

const signedRequestMock = vi.hoisted(() => vi.fn());
vi.mock('../auth/authService', () => ({ signedRequest: signedRequestMock }));

const REMOTE_RULES = {
  rulesVersion: 'rsv-1',
  lxPatterns: [{ pattern: 'lx\\.on\\s*\\(', desc: 'lx 事件' }],
  bakaV2Marker: '^//\\s*@baka-provider\\s+2',
  songLevelErrorPatterns: [{ pattern: '歌曲不存在', desc: '下架' }],
};

beforeEach(() => {
  store.clear();
  signedRequestMock.mockReset();
  // pluginFormatRules 是模块级单例缓存，逐用例复位模块保证隔离
  vi.resetModules();
});

describe('pluginFormatRules', () => {
  it('compileRulePattern：非法 pattern 返回 null（跳过该条）', async () => {
    const { compileRulePattern } = await import('./pluginFormatRules');
    expect(compileRulePattern('(')).toBeNull();
    expect(compileRulePattern('')).toBeNull();
    expect(compileRulePattern('abc')).not.toBeNull();
  });

  it('服务端拉取成功：下发规则生效，缓存落盘', async () => {
    signedRequestMock.mockResolvedValueOnce(REMOTE_RULES);
    const rules = await import('./pluginFormatRules');
    await rules.ensurePluginFormatRules();
    expect(rules.getRemoteLxPatterns()).not.toBeNull();
    expect(rules.getRemoteSongLevelErrorPatterns()).not.toBeNull();
    expect(rules.getLoadedPluginFormatRules()?.rulesVersion).toBe('rsv-1');
    expect(store.get('xianyu_plugin_format_rules_cache')).toContain('rsv-1');
  });

  it('服务端失败且无缓存：回退内置硬编码规则（isLxPluginScript/isSongLevelError 行为不变）', async () => {
    signedRequestMock.mockRejectedValueOnce(new Error('offline'));
    const rules = await import('./pluginFormatRules');
    const base = await import('./lxPluginEngineBase');
    await rules.ensurePluginFormatRules();
    expect(rules.getRemoteLxPatterns()).toBeNull();
    expect(rules.getRemoteSongLevelErrorPatterns()).toBeNull();
    // 内置规则仍然生效
    expect(await base.isLxPluginScript('lx.on(EVENT_NAMES.request, () => {})')).toBe(true);
    expect(await base.isSongLevelError('该歌曲已下架')).toBe(true);
  });

  it('服务端失败但有缓存：采用上次下发的缓存规则', async () => {
    store.set('xianyu_plugin_format_rules_cache', JSON.stringify(REMOTE_RULES));
    signedRequestMock.mockRejectedValueOnce(new Error('offline'));
    const rules = await import('./pluginFormatRules');
    await rules.ensurePluginFormatRules();
    expect(rules.getRemoteLxPatterns()).not.toBeNull();
    expect(rules.getRemoteSongLevelErrorPatterns()).not.toBeNull();
    expect(rules.getBakaV2Marker()).toBe('^//\\s*@baka-provider\\s+2');
  });

  it('isBakaV2PluginScript：无下发规则时用内置默认标记；下发标记生效', async () => {
    const rules = await import('./pluginFormatRules');
    expect(await rules.isBakaV2PluginScript('// @baka-provider 2\n...')).toBe(true);
    expect(await rules.isBakaV2PluginScript('module.exports = {};')).toBe(false);

    signedRequestMock.mockResolvedValueOnce({ ...REMOTE_RULES, bakaV2Marker: '^//\\s*@x-provider\\s+3' });
    await rules.ensurePluginFormatRules();
    expect(await rules.isBakaV2PluginScript('// @x-provider 3\n...')).toBe(true);
    expect(await rules.isBakaV2PluginScript('// @baka-provider 2\n...')).toBe(false);
  });

  it('isLxPluginScript 规则热更：下发规则加载成功后命中下发 pattern 即判定为 lx', async () => {
    store.set('xianyu_plugin_format_rules_cache', JSON.stringify(REMOTE_RULES));
    signedRequestMock.mockRejectedValueOnce(new Error('offline'));
    const rules = await import('./pluginFormatRules');
    const base = await import('./lxPluginEngineBase');
    await rules.ensurePluginFormatRules();
    // 命中下发 pattern
    expect(await base.isLxPluginScript('const x = 1; lx.on("request", handler);')).toBe(true);
    // musicfree 排除逻辑保留在判定最前
    expect(await base.isLxPluginScript('module.exports = { platform: "x", search: async () => {} };')).toBe(false);
  });
});
