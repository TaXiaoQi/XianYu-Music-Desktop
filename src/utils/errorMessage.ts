/**
 * 日志用错误文本：优先取 error 对象上的 message，否则退化为 String(error)。
 * 与面向用户展示的 errorText（带错误码/兜底文案）区分，日志里用本函数避免 `e?.message || e` 的 any 访问。
 */
export function errorMessageText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}
