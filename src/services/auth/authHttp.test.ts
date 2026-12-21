import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authedRequestMock, logApplicationEventMock } = vi.hoisted(() => ({
  authedRequestMock: vi.fn(),
  logApplicationEventMock: vi.fn(),
}));

vi.mock('../tauri/authApi', () => ({
  authApi: {
    authedRequest: authedRequestMock,
  },
}));

vi.mock('../applicationLogger', () => ({
  logApplicationEvent: logApplicationEventMock,
}));

import { parseApiEnvelope, signedRequest } from './authHttp';

describe('signedRequest timeout cleanup', () => {
  beforeEach(() => {
    authedRequestMock.mockReset();
    logApplicationEventMock.mockReset();
  });

  it('clears the outer timeout timer after a successful request', async () => {
    vi.useFakeTimers();
    try {
      authedRequestMock.mockResolvedValue({ code: 200, msg: 'ok', data: { value: 1 } });

      await expect(
        signedRequest<{ value: number }>('demo_action', {}, { timeoutMs: 95_000 }),
      ).resolves.toEqual({ value: 1 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the outer timeout timer after a failed request', async () => {
    vi.useFakeTimers();
    try {
      authedRequestMock.mockResolvedValue({ code: 500, msg: 'server error' });

      await expect(
        signedRequest('demo_action', {}, { timeoutMs: 30_000 }),
      ).rejects.toThrow('server error');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still rejects with the timeout error when the request hangs', async () => {
    vi.useFakeTimers();
    try {
      authedRequestMock.mockImplementation(() => new Promise(() => {}));

      const pending = signedRequest('slow_action', {}, { timeoutMs: 1_000 });
      const assertion = expect(pending).rejects.toThrow('请求超时（1s），action=slow_action');
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('parseApiEnvelope runtime validation', () => {
  it('rejects non-object responses and reports a boundary warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => parseApiEnvelope(null)).toThrow('无效的接口响应');
      expect(() => parseApiEnvelope([{ code: 200 }])).toThrow('无效的接口响应');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[boundary:authHttp]'),
        null,
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('normalizes numeric string codes and ignores non-string msg', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const parsed = parseApiEnvelope<{ value: number }>({
        code: '200',
        msg: { text: 'bad' },
        data: { value: 7 },
      });
      expect(parsed).toEqual({ code: 200, msg: '', data: { value: 7 } });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('[boundary:authHttp]'),
        expect.anything(),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps valid envelopes intact and falls back to code 0 for invalid codes', () => {
    expect(parseApiEnvelope({ code: 401, msg: '登录已过期', data: null })).toEqual({
      code: 401,
      msg: '登录已过期',
      data: null,
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(parseApiEnvelope({ code: 'not-a-number', data: 'x' })).toEqual({
        code: 0,
        msg: '',
        data: 'x',
      });
    } finally {
      warnSpy.mockRestore();
    }
  });
});
