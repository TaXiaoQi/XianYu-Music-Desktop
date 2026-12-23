// 插件失败熔断/负缓存策略表 —— Core 单点（plugins::failure_ledger）消费侧。
//
// 桌面 TS 无法直接调 Rust 纯函数：分类正则表与 TTL 表由 Core
// tests/core_fixtures.rs 生成（fixtures/core/failure_ledger_policy.json，
// 再生成：cd XianYu-Music-Core; $env:UPDATE_FIXTURES='1';
// cargo test --test core_fixtures，随后复制到本目录）。
// 本文件为唯一消费入口：分类判定顺序 deterministic → capability → auth，
// 未命中归 transient；TTL 取表见各字段。
import policyJson from '../../../fixtures/core/failure_ledger_policy.json';
import { getFailurePolicyViaCore } from '../tauri/corePluginApi';

export interface FailureTtlRule {
  base: number;
  threshold: number;
  doubling: boolean;
  cap: number;
}

export interface FailureLedgerPolicy {
  classification: {
    order: string[];
    fallbackClass: string;
    patterns: {
      deterministic: string[];
      capability: string[];
      auth: string[];
    };
  };
  ttl: {
    deterministic: FailureTtlRule;
    capability: FailureTtlRule;
    auth: FailureTtlRule;
    transient: FailureTtlRule;
  };
  classifyVectors: { message: string; expected: string }[];
  ttlVectors: { class: string; consecutiveFailures: number; expected: number }[];
}

const raw = policyJson;

let corePolicy: FailureLedgerPolicy | null = null;
let coreCompiledPatterns: Record<'deterministic' | 'capability' | 'auth', RegExp[]> | null = null;

export const pluginFailurePolicy: FailureLedgerPolicy = {
  classification: {
    order: raw.classification.order,
    fallbackClass: raw.classification.fallback_class,
    patterns: raw.classification.patterns,
  },
  ttl: raw.ttl,
  classifyVectors: raw.classify_vectors,
  ttlVectors: raw.ttl_vectors.map((v) => ({
    class: v.class,
    consecutiveFailures: v.consecutive_failures,
    expected: v.expected,
  })),
};

// 预编译正则（对齐 Core error_patterns 的 (?i) 语义）。
const compiledPatterns: Record<'deterministic' | 'capability' | 'auth', RegExp[]> = {
  deterministic: pluginFailurePolicy.classification.patterns.deterministic.map(
    (p) => new RegExp(p, 'i'),
  ),
  capability: pluginFailurePolicy.classification.patterns.capability.map(
    (p) => new RegExp(p, 'i'),
  ),
  auth: pluginFailurePolicy.classification.patterns.auth.map((p) => new RegExp(p, 'i')),
};

/** 按策略表匹配报错文案（case-insensitive，对齐 Core）。 */
export function matchesFailurePatterns(
  msg: string,
  key: 'deterministic' | 'capability' | 'auth',
): boolean {
  const patterns = (corePolicy ? coreCompiledPatterns : null)?.[key] ?? compiledPatterns[key];
  return patterns.some((re) => re.test(msg));
}

/** 同类第 n 次连续失败后的熔断秒数（Core ban_ttl 表实现；0 = 未达阈值）。 */
export function failureBanTtl(
  key: 'deterministic' | 'capability' | 'auth' | 'transient',
  consecutiveFailures: number,
): number {
  const rule = (corePolicy ?? pluginFailurePolicy).ttl[key];
  if (consecutiveFailures < rule.threshold) return 0;
  if (!rule.doubling) return rule.cap;
  const doublings = Math.min(consecutiveFailures - rule.threshold, 8);
  return Math.min(rule.base * (1 << doublings), rule.cap);
}

/** 预热 Core 失败策略（分类正则 + TTL）：启动时调用，失败保留 fixture fallback。 */
export async function warmCoreFailurePolicy(): Promise<void> {
  try {
    const parsed = JSON.parse(await getFailurePolicyViaCore()) as FailureLedgerPolicy;
    if (!parsed?.classification?.patterns || !parsed?.ttl) return;
    const compiled: Record<'deterministic' | 'capability' | 'auth', RegExp[]> = {
      deterministic: parsed.classification.patterns.deterministic.map((p) => new RegExp(p, 'i')),
      capability: parsed.classification.patterns.capability.map((p) => new RegExp(p, 'i')),
      auth: parsed.classification.patterns.auth.map((p) => new RegExp(p, 'i')),
    };
    coreCompiledPatterns = compiled;
    corePolicy = parsed;
  } catch { /* Core 不可用：保留 fixture fallback */ }
}

/** Core 优先分类（异步，供需要明确结论的调用方使用）；失败回退本地。 */
export async function classifyFailureCoreFirst(
  message: string,
): Promise<'deterministic' | 'capability' | 'auth' | 'transient'> {
  if (corePolicy) {
    for (const key of ['deterministic', 'capability', 'auth'] as const) {
      if (matchesFailurePatterns(message, key)) return key;
    }
    return 'transient';
  }
  try {
    const { classifyFailureViaCore } = await import('../tauri/corePluginApi');
    const cls = await classifyFailureViaCore(message);
    if (cls === 'deterministic' || cls === 'capability' || cls === 'auth' || cls === 'transient') return cls;
  } catch { /* fallback */ }
  for (const key of ['deterministic', 'capability', 'auth'] as const) {
    if (matchesFailurePatterns(message, key)) return key;
  }
  return 'transient';
}
