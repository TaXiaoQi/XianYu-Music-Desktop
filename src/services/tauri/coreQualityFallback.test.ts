import { BAKA_TO_LEGACY_QUALITY_MAP, normalizeQualityKey, qualityKeyToBakaLegacyQuality } from '../domain/qualityLadder';
// 音质判定「Rust 优先、TS 表降级 fallback」两路径行为等价性测试。
// mock @tauri-apps/api/core 的 invoke，分别模拟：
// - Core 可用（返回与 Core music/quality.rs 一致的判定结果）
// - Core 不可用（invoke 拒绝，模拟低版本宿主/调用失败）
// 断言两路径下 normalizeQualityKey / qualityKeyToBakaLegacyQuality /
// resolveOnlinePlayQuality（含 ViaCore 候选序列）结果完全一致，且 spatial
// 这类 Core 暂缺键正确回退 TS 表。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import {
  getCoreQualityCacheStatus,
  resetCoreQualityCachesForTests,
  resolveOnlinePlayQualityViaCore,
  warmCoreQualityCaches,
} from './coreMusicApi';
import { ALL_QUALITY_KEYS, BAKA_PLUGIN_QUALITY_KEYS, resolveOnlinePlayQuality, type QualityKey } from '../../types';

// ===== Core music/quality.rs 行为镜像（spatial 不在 Core 梯子）=====
const CORE_LADDER = [
  'mgg', '128k', '192k', '320k', 'flac', 'flac24bit', 'hires', 'vinyl',
  'dolby', 'dts', 'atmos', 'atmos_plus', 'atmos_pro', 'master',
];
const CORE_ALIASES: Record<string, string> = {
  '96k': 'mgg', ogg96: 'mgg', '128': '128k', '192': '192k', ogg192: '192k',
  '320': '320k', ogg320: '320k', exhigh: '320k', sq: 'flac', super: 'flac',
  lossless: 'flac', flac24: 'flac24bit', '24bit': 'flac24bit',
  '24bits': 'flac24bit', '24_bit': 'flac24bit', 'hi-res': 'hires',
  hi_res: 'hires', hr: 'hires', galaxy: 'atmos', atmosplus: 'atmos_plus',
  'atmos+': 'atmos_plus', galaxy51: 'atmos_plus', atmospro: 'atmos_pro',
  galaxy916: 'atmos_pro',
};
function coreNormalize(raw: string): string | null {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '').replace(/-/g, '_');
  if (!normalized) return null;
  if (CORE_LADDER.includes(normalized)) return normalized;
  return CORE_ALIASES[normalized] ?? null;
}
function coreBakaLegacy(q: string): string | null {
  if (q === 'mgg' || q === '128k') return 'low';
  if (q === '192k') return 'standard';
  if (q === '320k') return 'high';
  if (CORE_LADDER.slice(4).includes(q)) return 'super';
  return null; // spatial 等 Core 梯子外的键
}
function coreCandidates(preferred: string, policy: string, declaredKeys: string[]): string[] {
  const desc = [...CORE_LADDER].reverse();
  let native: string[] = [];
  if (policy === 'pause') {
    native = [preferred];
  } else if (policy === 'higher') {
    const start = CORE_LADDER.indexOf(preferred);
    native = start >= 0 ? CORE_LADDER.slice(start) : [preferred];
  } else {
    const start = desc.indexOf(preferred);
    native = start >= 0 ? desc.slice(start) : [preferred];
  }
  if (declaredKeys.length > 0) {
    const filtered = native.filter(k => declaredKeys.includes(k));
    return filtered.length > 0 ? filtered : native;
  }
  return native;
}

function installCoreAvailableMock(): void {
  invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case 'normalize_quality_key':
        return Promise.resolve(coreNormalize(args.raw as string));
      case 'baka_to_mf_quality':
        return Promise.resolve(coreBakaLegacy(args.q as string));
      case 'quality_candidates':
        return Promise.resolve(coreCandidates(
          args.preferred as string,
          args.policy as string,
          args.declaredKeys as string[],
        ));
      default:
        return Promise.reject(new Error(`unexpected command: ${cmd}`));
    }
  });
}

function installCoreUnavailableMock(): void {
  invokeMock.mockImplementation(() => Promise.reject(new Error('host unavailable')));
}

// 全键空间探针（与 types/index.ts 内部预热键空间同口径）
const NORMALIZE_PROBE_KEYS = [...new Set<string>([
  ...ALL_QUALITY_KEYS,
  ...BAKA_PLUGIN_QUALITY_KEYS,
  ...Object.keys(CORE_ALIASES),
])];

async function warmWith(mode: 'available' | 'unavailable'): Promise<void> {
  if (mode === 'available') installCoreAvailableMock();
  else installCoreUnavailableMock();
  await warmCoreQualityCaches(NORMALIZE_PROBE_KEYS, ALL_QUALITY_KEYS);
}

beforeEach(() => {
  resetCoreQualityCachesForTests();
  invokeMock.mockClear();
});

describe('normalizeQualityKey：Core 可用 / 不可用两路径等价', () => {
  const CASES: Array<[unknown, QualityKey | null]> = [
    ['96k', 'mgg'],
    ['  FLAC24BIT ', 'flac24bit'],
    ['hi-res', 'hires'],
    ['Atmos+', 'atmos_plus'],
    ['galaxy916', 'atmos_pro'],
    ['exhigh', '320k'],
    ['super', 'flac'],
    ['spatial', 'spatial'], // Core 梯子暂缺 → 回退 TS 表
    ['master', 'master'],
    ['unknown', null],
    [undefined, null],
    [123, null],
  ];

  it('Core 不可用：全部走 TS 表', async () => {
    await warmWith('unavailable');
    expect(getCoreQualityCacheStatus().normalize).toBe('unavailable');
    for (const [input, expected] of CASES) {
      expect(normalizeQualityKey(input)).toBe(expected);
    }
  });

  it('Core 可用：结果与 TS 表路径完全一致（spatial 经 fallback）', async () => {
    await warmWith('available');
    expect(getCoreQualityCacheStatus().normalize).toBe('ready');
    for (const [input, expected] of CASES) {
      expect(normalizeQualityKey(input)).toBe(expected);
    }
    // 确认确实走了 Core IPC
    expect(invokeMock).toHaveBeenCalledWith('normalize_quality_key', { raw: '96k' });
  });
});

describe('qualityKeyToBakaLegacyQuality：Core 可用 / 不可用两路径等价', () => {
  it('Core 不可用：全部走 TS 表', async () => {
    await warmWith('unavailable');
    for (const q of ALL_QUALITY_KEYS) {
      expect(qualityKeyToBakaLegacyQuality(q)).toBe(BAKA_TO_LEGACY_QUALITY_MAP[q]);
    }
  });

  it('Core 可用：与 TS 表逐键一致（含 spatial fallback）', async () => {
    await warmWith('available');
    for (const q of ALL_QUALITY_KEYS) {
      expect(qualityKeyToBakaLegacyQuality(q)).toBe(BAKA_TO_LEGACY_QUALITY_MAP[q]);
    }
    expect(invokeMock).toHaveBeenCalledWith('baka_to_mf_quality', { q: 'spatial' });
  });
});

describe('resolveOnlinePlayQuality 候选序列：Core 可用 / 不可用两路径等价', () => {
  // 语义一致子域矩阵：非 pause、available 含 preferred、不含 spatial
  const MATRIX: Array<[QualityKey, QualityKey[] | null, 'lower' | 'higher' | 'pause']> = [
    ['320k', ['128k', '192k', '320k', 'flac'], 'lower'],
    ['320k', ['128k', '192k', '320k', 'flac'], 'higher'],
    ['flac', null, 'lower'],
    ['flac', null, 'higher'],
    ['192k', ['320k', '192k'], 'lower'],
    ['master', ['320k'], 'lower'],
    ['atmos', ['atmos', 'dts', '320k'], 'higher'],
  ];

  for (const behavior of ['lower', 'higher', 'pause'] as const) {
    it(`TS 基线锁定（fallbackBehavior=${behavior}）：Core 不可用时 ViaCore 全部返回 null`, async () => {
      await warmWith('unavailable');
      for (const [preferred, avail] of MATRIX) {
        resolveOnlinePlayQuality(preferred, avail, behavior); // TS 实现保持可正常出序列
        await expect(resolveOnlinePlayQualityViaCore(preferred, avail, behavior)).resolves.toBeNull();
      }
    });
  }

  it('Core 可用：语义一致子域内 ViaCore 与 TS 输出严格一致', async () => {
    await warmWith('available');
    for (const [preferred, avail, behavior] of MATRIX) {
      const ts = resolveOnlinePlayQuality(preferred, avail, behavior);
      const viaCore = await resolveOnlinePlayQualityViaCore(preferred, avail, behavior);
      const inSubdomain = avail && avail.includes(preferred) && !avail.includes('spatial');
      if (inSubdomain) expect(viaCore).toEqual(ts);
      else expect(viaCore).toBeNull(); // 子域外（avail=null 默认全键含 spatial 等）不接入
    }
    // 同签名去重：第二次调用不再发 IPC
    const callsBefore = invokeMock.mock.calls.length;
    await resolveOnlinePlayQualityViaCore('320k', ['128k', '192k', '320k', 'flac'], 'lower');
    expect(invokeMock.mock.calls.length).toBe(callsBefore);
  });

  it('Core 可用但可用集含 spatial：ViaCore 拒绝接入，回退 TS', async () => {
    await warmWith('available');
    const avail: QualityKey[] = ['atmos', 'spatial'];
    expect(await resolveOnlinePlayQualityViaCore('atmos', avail, 'higher')).toBeNull();
    expect(resolveOnlinePlayQuality('atmos', avail, 'higher')).toEqual(['atmos', 'spatial']);
  });

  it('Core 不可用：ViaCore 返回 null，调用方回退 TS', async () => {
    await warmWith('unavailable');
    const viaCore = await resolveOnlinePlayQualityViaCore('320k', ['128k', '192k', '320k', 'flac'], 'lower');
    expect(viaCore).toBeNull();
    expect(resolveOnlinePlayQuality('320k', ['128k', '192k', '320k', 'flac'], 'lower'))
      .toEqual(['320k', '192k', '128k']);
  });
});

describe('缓存层基础行为', () => {
  it('预热 in-flight 去重：并发预热只发一轮 IPC', async () => {
    installCoreAvailableMock();
    await Promise.all([
      warmCoreQualityCaches(NORMALIZE_PROBE_KEYS, ALL_QUALITY_KEYS),
      warmCoreQualityCaches(NORMALIZE_PROBE_KEYS, ALL_QUALITY_KEYS),
      warmCoreQualityCaches(NORMALIZE_PROBE_KEYS, ALL_QUALITY_KEYS),
    ]);
    const normalizeCalls = invokeMock.mock.calls.filter(c => c[0] === 'normalize_quality_key');
    const bakaCalls = invokeMock.mock.calls.filter(c => c[0] === 'baka_to_mf_quality');
    expect(normalizeCalls).toHaveLength(NORMALIZE_PROBE_KEYS.length);
    expect(bakaCalls).toHaveLength(ALL_QUALITY_KEYS.length);
    // 已就绪后再预热直接短路
    await warmCoreQualityCaches(NORMALIZE_PROBE_KEYS, ALL_QUALITY_KEYS);
    expect(invokeMock.mock.calls.filter(c => c[0] === 'normalize_quality_key'))
      .toHaveLength(NORMALIZE_PROBE_KEYS.length);
  });

  it('Core 部分失败：该表整表降级 unavailable，判定仍可用', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'baka_to_mf_quality') return Promise.reject(new Error('boom'));
      return Promise.resolve(coreNormalize('96k'));
    });
    await warmCoreQualityCaches(['96k', 'flac'], ['mgg']);
    expect(getCoreQualityCacheStatus().normalize).toBe('ready');
    expect(getCoreQualityCacheStatus().bakaLegacy).toBe('unavailable');
    expect(qualityKeyToBakaLegacyQuality('320k')).toBe('high');
    expect(normalizeQualityKey('96k')).toBe('mgg');
  });
});
