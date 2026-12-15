// Core 防漂移同步测试：桌面 pluginSync.ts（contentHash / pluginHasHttpSource）
// vs Core 生成的 fixture（fixtures/core/sync_fingerprint.json）。
// 期望 hash 由桌面 TS 实现现算写入 fixture；Core（src/plugins/sync_fingerprint.rs）、
// Mobile/Watch Dart 消费同一份文件，任何一端语义漂移都会在此暴露。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contentHash, pluginHasHttpSource } from './pluginSync';

// 相对本测试文件（src/services/domain/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('sync_fingerprint.json');

describe('桌面 contentHash 与 Core fixture 一致（sync_fingerprint.json）', () => {
  it('内容指纹向量逐条一致（含键排序/unicode/astral 键）', async () => {
    for (const v of fixture.content_hash_vectors as Array<{
      name: string;
      script: string;
      userVars: Record<string, string>;
      expected: string;
    }>) {
      const got = await contentHash(v.script, v.userVars);
      expect(got, `vector ${v.name}`).toBe(v.expected);
    }
  });
});

describe('桌面 pluginHasHttpSource 与 Core fixture 一致（sync_fingerprint.json）', () => {
  it('http 源判定向量逐条一致（大小写不敏感、不 trim）', () => {
    for (const v of fixture.http_source_vectors as Array<{
      sourceUrl: string;
      filePath: string;
      expected: boolean;
    }>) {
      const got = pluginHasHttpSource({
        sourceUrl: v.sourceUrl,
        filePath: v.filePath,
      } as any);
      expect(got, `sourceUrl=${v.sourceUrl} filePath=${v.filePath}`).toBe(v.expected);
    }
  });
});
