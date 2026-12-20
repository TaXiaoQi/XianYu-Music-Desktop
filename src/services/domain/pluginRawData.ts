// 原始条目/沙箱元数据类型已下沉到 types 层，此处保留原导出路径兼容旧引用。
export type { PluginRawItem, PluginSandboxMetadata } from '../../types/pluginRawData';

/** 将未知值收窄为普通键值对象（数组/null/原始值返回 null） */
export function asRawRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 插件调用失败日志：优先取 error.message，退化到字符串化（区别于对用户展示的 errorText） */
export function pluginErrorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

interface LastPluginErrorHost {
  __lastPluginError?: string;
}

/** 记录最近一次插件错误（跨模块共享诊断状态） */
export function setLastPluginError(message: string): void {
  (globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError = message;
}

/** 读取最近一次插件错误（已 trim） */
export function getLastPluginErrorText(): string {
  return String((globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError || '').trim();
}
