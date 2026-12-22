import { describe, expect, it } from 'vitest';

import {
  preloadTraditionalConverters,
  toSimplified,
  toTraditional,
  traditionalConverterReady,
} from './traditional';

describe('lazy OpenCC converters', () => {
  it('keeps text unchanged before preload and converts after preload', async () => {
    expect(traditionalConverterReady.value).toBe(false);
    expect(toTraditional('设置')).toBe('设置');

    await preloadTraditionalConverters();
    expect(traditionalConverterReady.value).toBe(true);
    expect(toTraditional('设置')).toBe('設定');
    expect(toSimplified('資訊')).toBe('信息');
  });
});
