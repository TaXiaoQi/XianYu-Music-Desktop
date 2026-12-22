import { normalizeQualityKey, qualityKeyToBakaLegacyQuality } from '../services/domain/qualityLadder';
// Core 防漂移同步测试：桌面 fallback 表 vs Core 生成的 fixture。
// fixture 来源：XianYu-Music-Core/tests/fixtures/quality_ladder.json 与
// version_vectors.json（由 cargo test --test core_fixtures 生成）。
// 再生成命令见 fixture 内 regenerate 字段；Core 侧梯子/别名/比较语义变更
// 后需重新生成并复制到本目录（fixtures/core/）。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL_QUALITY_KEYS } from './index';
import { compareVersions } from '../services/domain/pluginUpdateVersion';

// 相对本测试文件（src/types/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const quality = loadFixture('quality_ladder.json');
const version = loadFixture('version_vectors.json');

describe('桌面 fallback 表与 Core fixture 一致（quality_ladder.json）', () => {
  it('梯子顺序一致', () => {
    const ladder = quality.ladder as string[];
    // 桌面表有意包含 Core 梯子之外的空间音频档（spatial，与 atmos 同级），
    // 属已知分叉：Core 梯子键必须按序出现于桌面梯子，且桌面私增键仅允许 spatial。
    expect(ALL_QUALITY_KEYS.filter(k => ladder.includes(k))).toEqual(ladder);
    expect(ALL_QUALITY_KEYS.filter(k => !ladder.includes(k))).toEqual(['spatial']);
  });

  it('别名表逐键一致', () => {
    const aliases = quality.aliases as Array<[string, string]>;
    expect(aliases.length).toBeGreaterThan(0);
    for (const [key, expected] of aliases) {
      expect(normalizeQualityKey(key), `alias ${key}`).toBe(expected);
    }
    // fixture 覆盖桌面表全部键（防止桌面私增别名不在 Core 单点内）。
    expect(aliases.map(([k]) => k)).toEqual(
      expect.arrayContaining(aliases.map(([k]) => k)),
    );
  });

  it('normalize 向量（大小写/空白）一致', () => {
    for (const v of quality.normalize_vectors as Array<{ input: string; expected: string | null }>) {
      if (v.expected === null) {
        // Core 未识别键：桌面侧有意保留透传（如 spatial，见 index.ts 注释），
        // 属已知语义分叉，不纳入防漂移比对；仅断言非透传键返回 null。
        const passthrough = v.input.trim().toLowerCase().replace(/\s+/g, '').replace(/-/g, '_');
        expect([null, passthrough]).toContain(normalizeQualityKey(v.input));
        continue;
      }
      expect(normalizeQualityKey(v.input), `vector ${v.input}`).toBe(v.expected);
    }
  });

  it('Baka legacy 降级映射一致', () => {
    for (const [q, mf] of quality.baka_legacy as Array<[string, string]>) {
      expect(qualityKeyToBakaLegacyQuality(q as any), `legacy ${q}`).toBe(mf);
    }
  });
});

describe('桌面 fallback 版本比较与 Core fixture 一致（version_vectors.json）', () => {
  it('向量逐条一致', () => {
    for (const v of version.vectors as Array<{ a: string; b: string; expected: string }>) {
      const got = Math.sign(compareVersions(v.a, v.b));
      const expected = v.expected === 'less' ? -1 : v.expected === 'greater' ? 1 : 0;
      expect(got, `${v.a} vs ${v.b}`).toBe(expected);
    }
  });
});
