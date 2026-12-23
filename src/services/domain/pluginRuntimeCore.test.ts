// 插件运行时规则 Core 优先路径 / 本地 fallback 双路径测试：
// 通过 mock @tauri-apps/api/core 的 invoke 模拟 Core 可用与不可用，
// 锁定插件编排薄层（LX / Baka / 用户变量）在主路径调用 Core 命令、
// 宿主不可用时回退本地实现且语义一致。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import type { PluginSource } from '../../types';
import {
  normalizePluginUserVariablesCoreFirst,
  normalizePluginUserVariables,
} from './pluginEngineBase';
import {
  normalizeLxMusicUrlCoreFirst,
  normalizeLxLyricResponseCoreFirst,
  parseLxScriptInfoCoreFirst,
  parseLxScriptInfo,
} from './lxPluginEngineBase';
import {
  extractOnlySupportedQualityCoreFirst,
  normalizeSupportedQualitiesCoreFirst,
  cleanKugouPluginUrlCoreFirst,
  detectLyricFormatCoreFirst,
  inferActualQualityFromMediaUrlCoreFirst,
  adaptMediaItemForPluginQualityCoreFirst,
  type BakaLyricFormat,
} from './bakaPluginManagerBase';

const source: PluginSource = {
  id: 'kg-plugin',
  name: '酷狗音乐',
  format: 'musicfree',
  version: '1.0.0',
  author: '',
  description: '',
  filePath: 'source.js',
  importedAt: 1,
  enabled: true,
  sources: ['酷狗音乐'],
};

function installCoreAvailableMock(): void {
  invokeMock.mockImplementation((cmd: string) => {
    switch (cmd) {
      case 'plugin_normalize_user_variables_core':
        return Promise.resolve(JSON.stringify([
          { name: 'coreToken', type: 'password', defaultValue: '', options: [], required: true },
        ]));
      case 'plugin_normalize_lx_music_url_core':
        return Promise.resolve('https://core.example/a.mp3');
      case 'plugin_normalize_lx_lyric_response_core':
        return Promise.resolve(JSON.stringify({
          lyric: '[00:01.00]core',
          tlyric: null,
          rlyric: null,
          lxlyric: null,
          yrc: null,
          qrc: null,
          eslrc: null,
        }));
      case 'plugin_parse_lx_script_info_core':
        return Promise.resolve(JSON.stringify({
          name: 'Core解析名',
          version: '9.9.9',
          author: 'core',
          description: '',
          homepage: 'https://core.example',
        }));
      case 'plugin_normalize_supported_qualities_core':
        return Promise.resolve(JSON.stringify(['128k', 'flac']));
      case 'plugin_extract_supported_quality_core':
        return Promise.resolve('320k');
      case 'plugin_clean_kugou_url_core':
        return Promise.resolve('https://core.example/clean.mp3');
      case 'plugin_detect_lyric_format_core':
        return Promise.resolve('qrc');
      case 'plugin_infer_actual_quality_core':
        return Promise.resolve('flac');
      case 'plugin_adapt_baka_media_item_core':
        return Promise.resolve(JSON.stringify({ id: 'core-adapted', hash: 'core-hash' }));
      default:
        return Promise.reject(new Error(`unexpected command: ${cmd}`));
    }
  });
}

function installCoreUnavailableMock(): void {
  invokeMock.mockImplementation(() => Promise.reject(new Error('host unavailable')));
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe('插件编排规则 Core 可用：主路径走 Core 命令', () => {
  beforeEach(() => installCoreAvailableMock());

  it('用户变量归一 / 静态提取走 Core', async () => {
    const vars = await normalizePluginUserVariablesCoreFirst({ raw: 'x' });
    expect(vars).toEqual([
      { name: 'coreToken', type: 'password', defaultValue: '', options: [], required: true },
    ]);
    expect(invokeMock).toHaveBeenCalledWith(
      'plugin_normalize_user_variables_core',
      { rawJson: '{"raw":"x"}' },
    );
  });

  it('LX 响应归一 / 脚本头解析走 Core', async () => {
    expect(await normalizeLxMusicUrlCoreFirst({ url: 'https://local' })).toBe('https://core.example/a.mp3');
    expect(invokeMock).toHaveBeenCalledWith(
      'plugin_normalize_lx_music_url_core',
      { responseJson: '{"url":"https://local"}' },
    );
    const lyric = await normalizeLxLyricResponseCoreFirst({ lyric: 'x' });
    expect(lyric.lyric).toBe('[00:01.00]core');
    const info = await parseLxScriptInfoCoreFirst('/* @name 本地 */');
    expect(info).toEqual({
      name: 'Core解析名',
      version: '9.9.9',
      author: 'core',
      description: '',
      homepage: 'https://core.example',
    });
  });

  it('Baka 音质 / 歌词格式 / URL / 媒体适配走 Core', async () => {
    expect(await normalizeSupportedQualitiesCoreFirst(['standalone'])).toEqual(['128k', 'flac']);
    expect(await extractOnlySupportedQualityCoreFirst('仅支持 128k')).toBe('320k');
    expect(await cleanKugouPluginUrlCoreFirst('x https://a/b.mp3')).toBe('https://core.example/clean.mp3');
    expect(await detectLyricFormatCoreFirst('[00:01.00]x')).toBe('qrc');
    expect(await inferActualQualityFromMediaUrlCoreFirst('https://x/a?quality=320k')).toBe('flac');
    const media = { id: 'local', hash: 'h', '320hash': 'h320' };
    const adapted = await adaptMediaItemForPluginQualityCoreFirst(source, media, '320k');
    expect(adapted).toEqual({ id: 'core-adapted', hash: 'core-hash' });
    expect(invokeMock).toHaveBeenCalledWith(
      'plugin_adapt_baka_media_item_core',
      expect.objectContaining({ qualityKey: '320k' }),
    );
  });
});

describe('插件编排规则 Core 不可用：回退本地实现', () => {
  beforeEach(() => installCoreUnavailableMock());

  it('用户变量归一 fallback 与原实现一致', async () => {
    const raw = { token: 'abc', mode: { type: 'select', options: ['a', 'b'] } };
    const coreFirst = await normalizePluginUserVariablesCoreFirst(raw);
    expect(coreFirst).toEqual(normalizePluginUserVariables(raw));
  });

  it('LX 归一 fallback 保留原有解析语义', async () => {
    expect(await normalizeLxMusicUrlCoreFirst({ url: 'https://fallback.example/a.mp3' }))
      .toBe('https://fallback.example/a.mp3');
    expect(await normalizeLxMusicUrlCoreFirst({ url: 'ftp://bad' })).toBeNull();

    const lyric = await normalizeLxLyricResponseCoreFirst({
      lyric: '[00:01.00]fallback',
      tlyric: '译文',
    });
    expect(lyric.lyric).toBe('[00:01.00]fallback');
    expect(lyric.tlyric).toBe('译文');
    await expect(normalizeLxLyricResponseCoreFirst({ foo: 1 })).rejects.toThrow('lyric response missing or empty');

    const script = '/*\n * @name 本地插件\n * @version 1.0.0\n * @homepage https://local.example\n */';
    expect(await parseLxScriptInfoCoreFirst(script)).toEqual(parseLxScriptInfo(script));
  });

  it('Baka 规则 fallback 保留原有判定语义', async () => {
    expect(await normalizeSupportedQualitiesCoreFirst(['128k', 'flac', 'flac']))
      .toEqual(['128k', 'flac']);
    expect(await normalizeSupportedQualitiesCoreFirst(['spatial', 'bad']))
      .toEqual(['spatial']);
    expect(await normalizeSupportedQualitiesCoreFirst({ bad: true })).toBeNull();
    expect(await extractOnlySupportedQualityCoreFirst('当前仅支持 128k 音质')).toBe('128k');
    expect(await extractOnlySupportedQualityCoreFirst('网络超时')).toBeUndefined();
    expect(await cleanKugouPluginUrlCoreFirst('前缀 https://a.example/b.mp3"));'))
      .toBe('https://a.example/b.mp3');
    expect(await detectLyricFormatCoreFirst('[00:01.00]hello')).toBe('lrc');
    const fmt: BakaLyricFormat = await detectLyricFormatCoreFirst('<?xml version="1.0"?>');
    expect(fmt).toBe('ttml');
    expect(await inferActualQualityFromMediaUrlCoreFirst('https://x/a.mp3?quality=flac'))
      .toBe('flac');

    const media = { id: 'orig', hash: 'h', '320hash': 'h320', sqhash: 'hsq' };
    const adapted = await adaptMediaItemForPluginQualityCoreFirst(
      { ...source, name: '酷狗音乐', id: 'kg' },
      media,
      '320k',
    );
    expect(adapted.id).toBe('h320');
    expect(adapted['320hash']).toBe('h320');
    // 非酷狗源不改写
    const same = await adaptMediaItemForPluginQualityCoreFirst(
      { ...source, name: '网易云音乐', id: 'wy' },
      media,
      '320k',
    );
    expect(same.id).toBe('orig');
  });
});
