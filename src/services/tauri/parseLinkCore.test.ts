// parseLinkViaCore「Core 优先、TS parseLink fallback」酷狗 gcid /
// global_collection_id 整串透传与网易短链形态一致性锁定。
// Core（music/playlist_link.rs，commit 6b45cd8 补齐桌面差异）对 gcid /
// global_collection_id 命中返回「输入整串」——与桌面 matchKg 行为一致；
// 本测试逐用例核对，防止两端行为漂移。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { parseLinkViaCore } from './coreMusicApi';
import { parseLink } from '../domain/playlistImportBase';

// ===== Core music/playlist_link.rs 行为镜像 =====
const PATTERNS = [
  /\/playlist\/(\d+)/,
  /\/playlist\/(\d+)\/\d+\/.+/,
  /[?&]id=(\d+)/,
  /playlistId=(\d+)/,
  /playlists?_detail\/(\d+)/,
  /\/playsquare\/(\d+)/,
  /\/(\d+)\.html/,
  /\/special\/(?:single\/)?(\d+)/,
];
function platformFromUrl(t: string): string {
  const lower = t.toLowerCase();
  if (lower.includes('music.163.com') || lower.includes('netease') || lower.includes('163cn.tv') || lower.includes('y.music.163.com')) return 'netease';
  if (lower.includes('kugou')) return 'kugou';
  if (lower.includes('kuwo')) return 'kuwo';
  if (lower.includes('qq.com')) return 'qq';
  if (lower.includes('qishui') || lower.includes('douyin')) return 'qishui';
  return 'unknown';
}
function matchSheetPatterns(text: string): { platform: string; id: string } | null {
  if (/gcid_(\w+)/.test(text)) return { platform: 'kugou', id: text };
  for (const re of PATTERNS) {
    const m = re.exec(text);
    if (m) return { platform: platformFromUrl(text), id: m[1] as string };
  }
  if (text.includes('global_collection_id')) return { platform: 'kugou', id: text };
  return null;
}
function extractFirstUrl(text: string): string | null {
  return /https?:\/\/[^\s<>"{}|\\^`[\]]+/.exec(text)?.[0] ?? null;
}
function coreNormalize(input: string): { platform: string; id: string } | null {
  const t = input.trim();
  if (/^\d+$/.test(t)) return { platform: 'pure_id', id: t };
  if (!/^(?:\d{6,}$|https?:\/\/|\.com|\.cn|\.cc|netease|kugou|kuwo|qishui|douyin|qq\.com|gcid_|global_collection_id)/.test(t.toLowerCase())) {
    return null;
  }
  const candidates = [t];
  const extracted = extractFirstUrl(t);
  if (extracted && extracted !== t) candidates.push(extracted);
  for (const cand of candidates) {
    const hit = matchSheetPatterns(cand);
    if (hit) return hit;
  }
  return null;
}

function installCoreAvailableMock(): void {
  invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'normalize_sheet_link_keyword') {
      return Promise.resolve(coreNormalize(args.input as string));
    }
    return Promise.reject(new Error(`unexpected command: ${cmd}`));
  });
}
function installCoreUnavailableMock(): void {
  invokeMock.mockImplementation(() => Promise.reject(new Error('host unavailable')));
}

beforeEach(() => {
  invokeMock.mockReset();
});

// gcid / global_collection_id 整串透传 + 网易短链形态
const GCID_CASES = [
  'gcid_5h6fjuuehi9e5',
  'kugou.com gcid_5h6fjuuehi9e5',
  'https://t1.kugou.com/web/global_collection_id/GCD_AbC123',
];
// 已知行为差异（既有，非本次引入）：URL 同时含 ?id=N 与 global_collection_id 时，
// Core 通用模式序 [?&]id= 先于 global_collection_id 兜底 → 返回 id=N；
// TS matchKg 的 kgRegex1 要求 /(\d+).html → 不中 → 整串透传。
// parseLinkViaCore Core 优先，取 Core 结果；此处仅锁定差异存在。
const DIVERGENT_CASE = 'https://t1.kugou.com/song.html?id=1&global_collection_id=GCD_AbC123';
const WY_CASES = [
  'https://music.163.com/playlist/3594516232/1/abc/',
  'https://y.music.163.com/m/playlist?app_version=9.0.0&id=3594516232',
  'playlist?id=3594516232',
];
const FALLBACK_TO_TS_CASES = [
  'https://163cn.tv/AbCdE',
  '随便一段不含链接的文字',
];

describe('parseLinkViaCore：gcid 整串透传与短链形态两路径一致', () => {
  it('Core 不可用：全部走 TS parseLink', async () => {
    installCoreUnavailableMock();
    for (const c of [...GCID_CASES, ...WY_CASES, ...FALLBACK_TO_TS_CASES]) {
      expect(await parseLinkViaCore(c)).toEqual(parseLink(c));
    }
  });

  it('Core 可用：gcid / global_collection_id 整串透传（不剥前缀）', async () => {
    installCoreAvailableMock();
    // 裸 gcid 串：TS parseLink 不识别（需 kugou.com 域名），Core 单点识别为
    // kg 整串透传——行为差异如实锁定（Core 能力超集，TS fallback 不回归）。
    expect(await parseLinkViaCore('gcid_5h6fjuuehi9e5')).toEqual({
      source: 'kg', playlistId: 'gcid_5h6fjuuehi9e5',
    });
    for (const c of GCID_CASES.slice(1)) {
      const ts = parseLink(c);
      expect(ts?.source).toBe('kg');
      expect(await parseLinkViaCore(c)).toEqual(ts);
      // 整串透传锁定（Core 与 TS 均返回原串，不剥 gcid_ 前缀）
      expect(ts?.playlistId).toBe(c);
    }
    expect(invokeMock).toHaveBeenCalledWith('normalize_sheet_link_keyword', { input: GCID_CASES[0] });
  });

  it('Core 可用：网易常规与 query 形态与 TS 一致', async () => {
    installCoreAvailableMock();
    for (const c of WY_CASES) {
      expect(await parseLinkViaCore(c)).toEqual(parseLink(c));
    }
  });

  it('Core 未识别：回退 TS parseLink（行为不变）', async () => {
    installCoreAvailableMock();
    for (const c of FALLBACK_TO_TS_CASES) {
      expect(await parseLinkViaCore(c)).toEqual(parseLink(c));
    }
  });

  it('已知差异锁定：?id=N 与 global_collection_id 共存时 Core 取 id', async () => {
    installCoreAvailableMock();
    const viaCore = await parseLinkViaCore(DIVERGENT_CASE);
    expect(viaCore).toEqual({ source: 'kg', playlistId: '1' });
    // TS 行为对照：整串透传
    expect(parseLink(DIVERGENT_CASE)).toEqual({ source: 'kg', playlistId: DIVERGENT_CASE });
  });
});
