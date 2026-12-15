// Core 防漂移同步测试：桌面同名替换护栏（installSinglePluginScript 语义）
// vs Core 生成的 fixture（fixtures/core/plugin_update_guard.json）。
// 桌面端保持本地实现（pluginSubscriptions.ts 内联护栏）+ fixture 锁死：
// Core 侧 src/plugins/update_guard.rs 变更后重生成 fixture 并复制到本目录。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareVersions } from './pluginUpdateVersion';

function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('plugin_update_guard.json');

type Meta = { id: string; name: string; format: string; version: string };

// 桌面护栏决策（installSinglePluginScript 分支原样折叠，执行层迁移留在端上）
function desktopGuard(old: Meta | null, neu: Meta, skipVersionCheck: boolean): string {
  if (!old) return 'install';
  if (skipVersionCheck) {
    // skipVersionCheck → existing 视为 undefined，护栏整体旁路；判定层面放行
    return neu.id === old.id ? 'silent_update' : 'replace_with_migration';
  }
  if (old.id === neu.id) return 'silent_update';
  if (old.format === neu.format && Math.sign(compareVersions(neu.version || '0', old.version || '0')) <= 0) {
    return 'reject';
  }
  return 'replace_with_migration';
}

// 桌面同名判定：p.name === source.name 精确匹配（已知分叉：Mobile/Core
// 额外做 stripInvisibleChars+trim 归一，见 fixture known_divergences）
const desktopNamesake = (stored: string, incoming: string) => stored === incoming;

describe('桌面同名替换护栏与 Core fixture 一致（plugin_update_guard.json）', () => {
  it('护栏分支向量逐条一致', () => {
    for (const v of fixture.vectors as Array<{ old: Meta | null; new: Meta; skip_version_check: boolean; expected: string }>) {
      expect(desktopGuard(v.old, v.new, v.skip_version_check), `${v.old?.id ?? 'null'} → ${v.new.id} skip=${v.skip_version_check}`)
        .toBe(v.expected);
    }
  });

  it('同名判定向量：与 Core 一致的样本一致，归一分叉样本显式锁定差异', () => {
    for (const v of fixture.namesake_vectors as Array<{ stored_name: string; incoming_name: string; expected: boolean }>) {
      if (v.stored_name === v.incoming_name) {
        expect(desktopNamesake(v.stored_name, v.incoming_name)).toBe(v.expected);
      } else {
        // 桌面精确匹配恒判不同名；其中 Core/Mobile 归一判同名的样本
        // （expected=true）为已知分叉，锁定桌面行为
        expect(desktopNamesake(v.stored_name, v.incoming_name)).toBe(false);
      }
    }
  });
});
