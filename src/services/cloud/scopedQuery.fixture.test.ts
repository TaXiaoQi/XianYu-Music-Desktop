// Core 防漂移同步测试：桌面 filterCachedAudio / CloudFile.isAudio vs Core 生成的 fixture。
// fixture 来源：XianYu-Music-Core/tests/fixtures/scoped_query_vectors.json
// （cargo test --test core_fixtures 生成；再生成命令见 fixture 内 regenerate 字段）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CloudFile } from './cloudTypes';
import { filterCachedAudio } from './cloudScopedQuery';

// 相对本测试文件（src/services/cloud/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('scoped_query_vectors.json');

const fileOf = (j: any): CloudFile => new CloudFile({ id: j.id, name: j.name, isDir: j.isDir });

describe('桌面 audioExts fallback 与 Core fixture 一致（scoped_query_vectors.json）', () => {
  it('19 项扩展名清单一致', () => {
    const exts = fixture.audio_extensions as string[];
    expect(exts.length).toBe(19);
    expect([...CloudFile.audioExts].sort()).toEqual([...exts].sort());
  });

  it('isAudio 边界向量逐条一致（含 webm 差异点）', () => {
    for (const v of fixture.is_audio_name_vectors as Array<{ name: string; expected: boolean }>) {
      expect(new CloudFile({ id: 'x', name: v.name }).isAudio, `name ${v.name}`).toBe(v.expected);
    }
  });

  it('filterCachedAudio 向量逐条一致', async () => {
    for (const v of fixture.filter_vectors as Array<{ keyword: string; expected_ids: string[] }>) {
      const files = fixture.files as any[];
      const out = await filterCachedAudio(files.map(fileOf), v.keyword);
      expect(out.map(f => f.id), `keyword ${v.keyword}`).toEqual(v.expected_ids);
    }
  });
});
