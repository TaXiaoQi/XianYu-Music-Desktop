import { describe, expect, it } from 'vitest';

import { resolveFailureDetail } from './libraryRefreshFeedback';

describe('resolveFailureDetail', () => {
  it('reads CommandError objects instead of stringifying them', () => {
    expect(resolveFailureDetail({ code: 'io', message: '磁盘不可用' })).toBe(
      '磁盘不可用（code=io）',
    );
  });

  it('reads Error instances and plain strings', () => {
    expect(resolveFailureDetail(new Error('网络断开'))).toBe('网络断开');
    expect(resolveFailureDetail('权限不足')).toBe('权限不足');
  });

  it('never renders null, undefined, or empty details literally', () => {
    expect(resolveFailureDetail(null)).toBe('未知错误');
    expect(resolveFailureDetail(undefined)).toBe('未知错误');
    expect(resolveFailureDetail(new Error(''))).toBe('未知错误');
  });
});
