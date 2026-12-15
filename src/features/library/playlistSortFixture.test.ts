// Core 防漂移同步测试：桌面歌单排序（viewSortOrdering.orderPathsBySortMode）
// vs Core 生成的 fixture（fixtures/core/playlist_sort_vectors.json）。
// fixture 由 cargo test --test decision_fixtures 生成（Core src/music/playlist_sort.rs）；
// 再生成命令见 fixture 内 regenerate 字段，变更后需复制到本目录。
// 已知分叉见 fixture known_divergences：文本序 zh-CN localeCompare vs Core/Mobile
// 码点序、Name 档取 song.name vs path 基名（共享向量保证同值）、added_at 空值。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { orderPathsBySortMode } from './viewSortOrdering';
import type { Song } from '../../types';

// 相对本测试文件（src/features/library/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('playlist_sort_vectors.json');

type Vec = { id: string; title: string; name: string; artist: string; path: string; added_at_ms: number | null };

function toSongMap(songs: Vec[]): Map<string, Song> {
  return new Map(
    songs.map(s => [s.id, {
      name: s.name,
      title: s.title,
      artist: s.artist,
      path: s.path,
      added_at: s.added_at_ms ?? undefined,
    } as unknown as Song]),
  );
}

function orderDesktop(songs: Vec[], mode: string): string[] {
  const byId = toSongMap(songs);
  return orderPathsBySortMode(songs.map(s => s.id), mode as any, byId);
}

describe('桌面歌单排序与 Core fixture 一致（playlist_sort_vectors.json）', () => {
  it('共享向量逐条一致（纯 ASCII 交集样本）', () => {
    const songs = fixture.songs as Vec[];
    for (const v of fixture.vectors as Array<{ mode: string; desktop_mode: string | null; expected_order: string[] }>) {
      if (v.desktop_mode === null) {
        // 文本降序档桌面 UI 未暴露（方向暴露分叉，见 known_divergences），跳过
        continue;
      }
      expect(orderDesktop(songs, v.desktop_mode), `mode ${v.mode}`).toEqual(v.expected_order);
    }
  });

  it('基名向量与 Core file_base_name 一致', () => {
    const baseName = (p: string) => {
      let v = p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p;
      if (v.includes('\\')) v = v.slice(v.lastIndexOf('\\') + 1);
      return v;
    };
    for (const v of fixture.base_name_vectors as Array<{ path: string; expected: string }>) {
      expect(baseName(v.path), `path ${v.path}`).toBe(v.expected);
    }
  });

  it('locale 分歧样本：桌面 zh-CN 拼音序独立断言（Core/Mobile 码点序相反）', () => {
    const d = fixture.locale_divergence;
    const songs = d.songs as Vec[];
    expect(orderDesktop(songs, d.mode as string)).toEqual(d.desktop_zh_cn_expected_order as string[]);
    expect(d.core_and_mobile_expected_order).not.toEqual(d.desktop_zh_cn_expected_order);
  });

  it('added_at 空值语义分叉锁定：桌面 || 0 沉顶（asc），Mobile/Core 恒沉底', () => {
    const songs = fixture.songs as Vec[];
    const withNull: Vec[] = [...songs, { id: 's5', title: 'NoStamp', name: 'nostamp.mp3', artist: 'ada', path: 'lib/5/nostamp.mp3', added_at_ms: null }];
    const asc = orderDesktop(withNull, 'added_at_asc');
    // 桌面把 null 当 0：排在最前；Core/Mobile fixture（mobile_only_vectors）沉底
    expect(asc[0]).toBe('s5');
    const mobileOnly = fixture.mobile_only_vectors[0];
    expect(mobileOnly.expected_order[mobileOnly.expected_order.length - 1]).toBe('s5');
    expect(asc).not.toEqual(mobileOnly.expected_order);
  });
});
