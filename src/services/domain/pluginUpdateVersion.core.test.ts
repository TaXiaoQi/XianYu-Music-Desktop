// 版本号比较「Core 优先（compare_versions_core）、本地 TS 实现回退」两路径测试。
// mock @tauri-apps/api/core 的 invoke，分别模拟 Core 可用 / 不可用；
// 断言 compareVersionsCoreFirst 语义与本地 compareVersions（Core version.rs
// 对齐基准）一致，预发布 < 正式（1.0.0-beta < 1.0.0）等关键用例锁定。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { compareVersions, compareVersionsCoreFirst } from './pluginUpdateVersion';

// ===== Core version.rs 行为镜像（parse_version_parts + compare_version_token）=====
function parseVersionParts(v: string): Array<number | string> {
  let s = String(v).trim();
  if (s.startsWith('v') || s.startsWith('V')) s = s.slice(1).trimStart();
  const cs = [...s];
  let spaced = '';
  for (let i = 0; i < cs.length; i++) {
    spaced += cs[i];
    const next = cs[i + 1];
    if (next === undefined) break;
    const isDigit = /\d/.test(cs[i] as string);
    const nextIsAlpha = /[a-zA-Z]/.test(next);
    const isAlpha = /[a-zA-Z]/.test(cs[i] as string);
    const nextIsDigit = /\d/.test(next);
    if ((isDigit && nextIsAlpha) || (isAlpha && nextIsDigit)) spaced += '.';
  }
  return spaced
    .split(/[.\-_+]+/)
    .filter(p => p.length > 0)
    .map(p => (/^\d+$/.test(p) ? parseInt(p, 10) : p.toLowerCase()));
}
function compareVersionToken(a: number | string, b: number | string): number {
  const aNum = typeof a === 'number';
  const bNum = typeof b === 'number';
  if (aNum && bNum) return (a as number) - (b as number);
  if (aNum) return 1;
  if (bNum) return -1;
  return (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0;
}
function coreCompareVersions(a: string, b: string): number {
  const va = parseVersionParts(a);
  const vb = parseVersionParts(b);
  const maxLen = Math.max(va.length, vb.length);
  for (let i = 0; i < maxLen; i++) {
    const ta = i < va.length ? va[i] : 0;
    const tb = i < vb.length ? vb[i] : 0;
    const diff = compareVersionToken(ta, tb);
    if (diff !== 0) return diff;
  }
  return 0;
}

function installCoreAvailableMock(): void {
  invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'compare_versions_core') {
      // Core 契约：Ordering → -1/0/1（compare_versions_core 命令）
      return Promise.resolve(Math.sign(coreCompareVersions(args.a as string, args.b as string)));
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

const CASES: Array<[string, string]> = [
  ['1.0.0-beta', '1.0.0'],
  ['1.0.0', '1.0.0-beta'],
  ['2.0.1-beta.6', '2.0.1'],
  ['1.0.0-alpha', '1.0.0-beta'],
  ['1.0.0-rc', '1.0.0-beta'],
  ['v1.2.3', '1.2.3'],
  ['V 1.2.3', '1.2.3'],
  ['1.2.3b', '1.2.3.b'],
  ['1.2.3', '1.2.10'],
  ['1.2.3.4', '1.2.3'],
  ['1.2.3_4', '1.2.3+4'],
  ['2.0', '1.9.9'],
  ['1.2', '1.2.0'],
  ['1.0.0-beta.2', '1.0.0-beta.10'],
];

// TS 本地实现返回原始差值（如 4），Core 契约为 -1/0/1；调用方只用符号，
// 等价性按符号断言。
const signOf = (n: number) => Math.sign(n);

describe('compareVersionsCoreFirst：Core 可用 / 不可用两路径等价', () => {
  it('Core 不可用：全部走本地 TS 实现', async () => {
    installCoreUnavailableMock();
    for (const [a, b] of CASES) {
      expect(await compareVersionsCoreFirst(a, b)).toBe(compareVersions(a, b));
    }
  });

  it('Core 可用：与本地实现逐用例符号一致', async () => {
    installCoreAvailableMock();
    for (const [a, b] of CASES) {
      expect(signOf(await compareVersionsCoreFirst(a, b))).toBe(signOf(compareVersions(a, b)));
    }
    // 确认确实走了 Core IPC
    expect(invokeMock).toHaveBeenCalledWith('compare_versions_core', { a: '1.0.0-beta', b: '1.0.0' });
  });

  it('关键语义锁定：预发布 < 正式、缺段补 0、数值>字符串', async () => {
    installCoreAvailableMock();
    expect(await compareVersionsCoreFirst('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(await compareVersionsCoreFirst('1.0.0', '1.0.0-beta')).toBe(1);
    expect(await compareVersionsCoreFirst('1.2.3.4', '1.2.3')).toBe(1);
    // 尾段字母遇缺段补数值 0：数值 > 字符串（Core 与 TS 同语义）
    expect(await compareVersionsCoreFirst('1.2.3', '1.2.3b')).toBe(1);
    expect(await compareVersionsCoreFirst('1.2.3b', '1.2.4')).toBe(-1);
  });
});
