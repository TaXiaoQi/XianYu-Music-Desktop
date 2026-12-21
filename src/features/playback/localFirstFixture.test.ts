// Core 防漂移同步测试：播放本地优先决策（onlinePlaybackFacade /
// onlineFailover）vs Core 生成的 fixture（fixtures/core/local_first_vectors.json）。
// fixture 由 cargo test --test creds_localfirst_fixtures 生成（Core
// src/music/local_first.rs）。运行时保持桌面端本地实现，本测试仅锁语义：
// 精确播链键匹配、模糊匹配适用性（仅在线、网盘排除）、下载完成联运键全等。
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { prepareOnlinePlayback } from './onlinePlaybackFacade';
import { isOnlineStreamPath } from './onlineFailover';

function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('local_first_vectors.json');

describe('本地优先决策与 Core fixture 一致（local_first_vectors.json）', () => {
  it('总闸精确匹配向量：已下载且播链键全等 → 换本地源', async () => {
    for (const v of fixture.gate_vectors as Array<{
      local_path: string | null; song_source_key: string; downloaded_key: string | null; pref: string; expected: boolean;
    }>) {
      // Pref 分叉（off / offline_only 为 Core 预留档，桌面端当前无此设置）：仅锁 auto 档
      if (v.pref !== 'auto') continue;
      const resolved = await prepareOnlinePlayback(
        {
          audioFilePath: v.song_source_key,
          song: { title: 'T', name: 'T', artist: 'A', duration: 180, path: v.song_source_key } as any,
          requestedQuality: '320k',
          fallbackBehavior: 'fallback' as any,
        },
        {
          checkDownloaded: vi.fn(async () =>
            v.downloaded_key === v.song_source_key && v.local_path
              ? { songPath: v.song_source_key, filePath: v.local_path, fileName: 'song.mp3', quality: '320k', downloadedAt: 1 }
              : null),
          findFuzzyDownloaded: vi.fn(async () => null),
          getAvailableQualities: vi.fn(async () => []),
          resolveAudio: vi.fn(async (i: { audioFilePath: string }) => ({
            audioFilePath: i.audioFilePath,
            pluginHeaders: null,
            currentPlayingQuality: null,
            currentPlayingAudioUrl: null,
          })),
        },
      );
      expect(resolved.usingDownloadedAudioFile, `${v.song_source_key} local=${v.local_path}`).toBe(v.expected);
    }
  });

  it('模糊匹配适用性向量：仅在线播链参与、网盘歌排除', async () => {
    for (const v of fixture.kind_vectors as Array<{
      path: string; expected_kind: string; fuzzy_allowed: boolean;
    }>) {
      if (v.expected_kind === 'local') continue; // 本地歌不进在线准备链路
      if (v.path === 'plain/path.mp3') continue; // has_online_info 为 Mobile 语义（Core 超集），桌面端无此概念
      const findFuzzy = vi.fn(async () => null);
      await prepareOnlinePlayback(
        {
          audioFilePath: v.path,
          song: { title: 'T', name: 'T', artist: 'A', duration: 180, path: v.path } as any,
          requestedQuality: '320k',
          fallbackBehavior: 'fallback' as any,
        },
        {
          checkDownloaded: vi.fn(async () => null),
          findFuzzyDownloaded: findFuzzy,
          getAvailableQualities: vi.fn(async () => []),
          resolveAudio: vi.fn(async (i: { audioFilePath: string }) => ({
            audioFilePath: i.audioFilePath,
            pluginHeaders: null,
            currentPlayingQuality: null,
            currentPlayingAudioUrl: null,
          })),
        },
      );
      expect(findFuzzy.mock.calls.length > 0, `${v.path} fuzzy_allowed=${v.fuzzy_allowed}`).toBe(v.fuzzy_allowed);
    }
  });

  it('下载完成联运向量：当前播放键与刚下载键全等且为在线播链 → 切本地源', () => {
    for (const v of fixture.switch_vectors as Array<{
      current_key: string; just_downloaded_key: string; source_kind: string; pref: string; expected: boolean;
    }>) {
      // Pref 分叉（off 为 Core 预留档）；Desktop isOnlineStreamPath 为纯前缀判定
      if (v.pref !== 'auto') continue;
      if (v.source_kind === 'local') continue; // 桌面联运条件 isOnlineStreamPath(currentKey)，本地歌本就不进该分支
      const gate = isOnlineStreamPath(v.current_key) && v.current_key === v.just_downloaded_key;
      expect(gate, `${v.current_key} vs ${v.just_downloaded_key}`).toBe(v.expected);
    }
  });

  it('档位并集与已知分叉记录', () => {
    expect(fixture.pref_values).toEqual(['off', 'auto', 'offline_only']);
    expect(fixture.pref_semantics.auto).toContain('两端当前唯一在用档');
    expect((fixture.known_divergences as string[]).some((d) => d.includes('网盘歌只做精确匹配'))).toBe(true);
  });
});
