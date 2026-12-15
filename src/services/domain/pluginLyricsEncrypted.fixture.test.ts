// Core 防漂移同步测试：桌面 pluginLyricLooksEncrypted vs Core 生成的 fixture。
// fixture 来源：XianYu-Music-Core/tests/fixtures/lyric_encrypted_vectors.json
// （cargo test --test core_fixtures 生成；再生成命令见 fixture 内 regenerate 字段）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pluginLyricLooksEncrypted } from './pluginLyricsBuilder';

// 相对本测试文件（src/services/domain/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('lyric_encrypted_vectors.json');

describe('桌面 pluginLyricLooksEncrypted 与 Core fixture 一致（lyric_encrypted_vectors.json）', () => {
  it('向量逐条一致（空串/短文本/hex 密文/5% 边界/时间戳混入/明文 JSON 与 QRC）', () => {
    for (const v of fixture.vectors as Array<{ name: string; input: string; expected: boolean }>) {
      expect(pluginLyricLooksEncrypted(v.input), `vector ${v.name}`).toBe(v.expected);
    }
  });
});
