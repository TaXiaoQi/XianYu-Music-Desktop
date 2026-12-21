/**
 * 外部载荷/旧数据边界的开发期诊断：仅在 DEV 下输出，每类问题只告警一次，
 * 避免插件/同步高频轮询把控制台刷爆；生产构建会由 Vite 移除分支。
 */
const warnedIssues = new Set<string>();

export function warnBoundaryIssue(scope: string, message: string, detail?: unknown): void {
  if (!import.meta.env.DEV) return;
  const key = `${scope}:${message}`;
  if (warnedIssues.has(key)) return;
  warnedIssues.add(key);
  if (detail === undefined) {
    console.warn(`[boundary:${scope}] ${message}`);
  } else {
    console.warn(`[boundary:${scope}] ${message}`, detail);
  }
}
