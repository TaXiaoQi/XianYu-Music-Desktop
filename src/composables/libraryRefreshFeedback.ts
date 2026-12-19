import { errorText } from '../services/tauri/invoke';

/** 刷新动作返回的统计摘要（本应用只关心缺失歌曲数） */
interface RefreshSummaryLike {
  removedCount?: unknown;
}

export const REFRESH_OK_TEXT = '刷新成功';
export const REFRESH_FAILURE_PREFIX = '刷新失败: ';

/** 统一失败原因取值：兼容 CommandError 对象、Error 实例与字符串 */
export const resolveFailureDetail = (error: unknown): string => {
  if (error === null || error === undefined) return '未知错误';
  const detail = errorText(error).trim();
  return detail || '未知错误';
};

/** 摘要能翻译成文案时返回文案；结构不符时返回 null，由调用方兜底 */
export const describeLibraryRefresh = (summary: unknown): string | null => {
  if (!summary || typeof summary !== 'object' || !('removedCount' in summary)) {
    return null;
  }

  const removedCount = Number((summary as RefreshSummaryLike).removedCount) || 0;
  return removedCount > 0
    ? `刷新成功，检测到少了 ${removedCount} 首歌曲`
    : REFRESH_OK_TEXT;
};
