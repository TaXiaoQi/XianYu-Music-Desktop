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

import { signedRequest } from './authHttp';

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
