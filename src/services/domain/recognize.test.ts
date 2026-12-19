import { describe, expect, it } from 'vitest';

import {
  RECOGNIZE_CANCELLED,
  describeRecognizeError,
} from './recognize';

describe('describeRecognizeError', () => {
  it('treats a CommandError-shaped cancellation as cancelled', () => {
    expect(
      describeRecognizeError({ code: 'internal', message: RECOGNIZE_CANCELLED }),
    ).toEqual({ cancelled: true, message: RECOGNIZE_CANCELLED });
  });

  it('keeps the backend message from a CommandError object', () => {
    const message = '未捕获到系统音频，请确认系统正在播放音乐';
    expect(
      describeRecognizeError({ code: 'invalidArgument', message }),
    ).toEqual({ cancelled: false, message });
  });

  it('still supports Error instances and plain strings', () => {
    expect(describeRecognizeError(new Error('识别请求失败 (HTTP 500)'))).toEqual({
      cancelled: false,
      message: '识别请求失败 (HTTP 500)',
    });
    expect(describeRecognizeError('识别响应解析失败')).toEqual({
      cancelled: false,
      message: '识别响应解析失败',
    });
  });

  it('falls back to a generic message when no detail is available', () => {
    expect(describeRecognizeError({ code: 'internal', message: '   ' })).toEqual({
      cancelled: false,
      message: '识别过程出错',
    });
  });

  it('falls back for null, undefined and bare objects instead of String() literals', () => {
    expect(describeRecognizeError(null)).toEqual({
      cancelled: false,
      message: '识别过程出错',
    });
    expect(describeRecognizeError(undefined)).toEqual({
      cancelled: false,
      message: '识别过程出错',
    });
    expect(describeRecognizeError({})).toEqual({
      cancelled: false,
      message: '识别过程出错',
    });
  });
});
