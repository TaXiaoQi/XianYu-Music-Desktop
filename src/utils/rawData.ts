// 基础纯工具：把未知值收窄为普通对象（非数组/null/原始值返回 null）。
// 位于 utils 叶子层，供 utils 与 services/domain 共同复用（避免 utils 反向依赖 domain）。
export function asRawRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}
