import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import {
  assertCoreLoginOk,
  completeLoginViaCore,
  isCoreLoginIpcUnavailable,
  loginWithFieldsViaCore,
  resendDeviceSmsViaCore,
  sendLoginSmsViaCore,
  submitSmsCodeViaCore,
} from './coreLoginSupport';
import { CloudAccount, CloudException, CloudSmsRequiredException } from '../cloudTypes';
import { Ecloud189Provider } from './ecloud189Provider';
import { Mobile139Provider } from './mobile139Provider';
import { ThunderProvider } from './thunderProvider';

function proxyOut(result: unknown): string {
  return JSON.stringify({ result });
}

function lastReqJson(): Record<string, unknown> {
  const calls = invokeMock.mock.calls;
  const last = calls[calls.length - 1]!;
  expect(last[0]).toBe('cloud_proxy');
  const args = last[1] as { reqJson: string };
  return JSON.parse(args.reqJson) as Record<string, unknown>;
}

const accountPayload = {
  provider: 'ecloud189',
  accountId: '16608240512',
  nickname: '16608240512',
  cred: { cookie: 'SESSION=x' },
  boundAt: 1700000000000,
};

beforeEach(() => {
  invokeMock.mockReset();
});

describe('coreLoginSupport 主路径（Core IPC）', () => {
  it('loginWithFields 成功返回 Core 账号且不回退', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({ status: 'account', account: accountPayload }),
    );
    const fallback = vi.fn();
    const account = await loginWithFieldsViaCore(
      'ecloud189',
      { username: '16608240512', password: 'pw' },
      fallback,
    );
    expect(fallback).not.toHaveBeenCalled();
    expect(account.provider).toBe('ecloud189');
    expect(account.accountId).toBe('16608240512');
    expect(account.cred).toEqual({ cookie: 'SESSION=x' });
    const req = lastReqJson();
    expect(req['provider']).toBe('ecloud189');
    expect(req['op']).toBe('login_with_fields');
    expect(req['params']).toEqual({
      fields: { username: '16608240512', password: 'pw' },
    });
  });

  it('smsRequired 转为 CloudSmsRequiredException 且保留 hint', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({
        status: 'smsRequired',
        username: '16608240512',
        hint: '验证码将发送至 16608240512',
      }),
    );
    const fallback = vi.fn();
    let caught: unknown;
    try {
      await loginWithFieldsViaCore('mobile139', { phone: '16608240512' }, fallback);
    } catch (e) {
      caught = e;
    }
    expect(fallback).not.toHaveBeenCalled();
    expect(caught).toBeInstanceOf(CloudSmsRequiredException);
    const sms = caught as CloudSmsRequiredException;
    expect(sms.username).toBe('16608240512');
    expect(sms.hint).toBe('验证码将发送至 16608240512');
  });

  it('completeLogin 透传 token/cookies 并解析账号', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({
        status: 'account',
        account: {
          ...accountPayload,
          provider: 'thunder',
          accountId: 'U1',
          nickname: '迅雷用户',
          cred: { refreshToken: 'rt' },
        },
      }),
    );
    const fallback = vi.fn();
    const account = await completeLoginViaCore(
      'thunder',
      { token: '{"rt":"rt"}', cookies: { a: '1' } },
      fallback,
    );
    expect(fallback).not.toHaveBeenCalled();
    expect(account.accountId).toBe('U1');
    const req = lastReqJson();
    expect(req['op']).toBe('complete_login');
    expect(req['params']).toEqual({ token: '{"rt":"rt"}', cookies: { a: '1' } });
  });

  it('submitSmsCode 与 resendDeviceSms 正常返回', async () => {
    invokeMock.mockResolvedValueOnce(
      proxyOut({ status: 'account', account: accountPayload }),
    );
    const account = await submitSmsCodeViaCore('ecloud189', '16608240512', '123456', async () => {
      throw new Error('fallback should not run');
    });
    expect(account.accountId).toBe('16608240512');
    const smsReq = lastReqJson();
    expect(smsReq['op']).toBe('submit_sms_code');
    expect(smsReq['params']).toEqual({ username: '16608240512', smsCode: '123456' });

    invokeMock.mockResolvedValueOnce(proxyOut({ status: 'ok' }));
    const fallback = vi.fn();
    await resendDeviceSmsViaCore('ecloud189', '16608240512', fallback);
    expect(fallback).not.toHaveBeenCalled();
    const resendReq = lastReqJson();
    expect(resendReq['op']).toBe('resend_device_sms');
    expect(resendReq['params']).toEqual({ username: '16608240512' });
  });

  it('sendLoginSms 走 Core 并透传 fields', async () => {
    invokeMock.mockResolvedValue(proxyOut({ status: 'ok' }));
    await sendLoginSmsViaCore('mobile139', { phone: '16608240512' }, async () => {});
    const req = lastReqJson();
    expect(req['op']).toBe('send_login_sms');
    expect(req['params']).toEqual({ fields: { phone: '16608240512' } });
  });

  it('业务错误透传为 CloudException 且不回退', async () => {
    invokeMock.mockRejectedValue({ code: 'internal', message: '账号或密码错误' });
    const fallback = vi.fn();
    await expect(
      loginWithFieldsViaCore('ecloud189', { username: 'u', password: 'p' }, fallback),
    ).rejects.toThrow(CloudException);
    expect(fallback).not.toHaveBeenCalled();

    invokeMock.mockRejectedValue({ code: 'internal', message: '验证码错误' });
    const resendFallback = vi.fn();
    await expect(
      resendDeviceSmsViaCore('ecloud189', 'u', resendFallback),
    ).rejects.toThrow('验证码错误');
    expect(resendFallback).not.toHaveBeenCalled();
  });
});

describe('coreLoginSupport fallback（仅 IPC 不可用）', () => {
  it.each([
    'window is not defined',
    '__TAURI_INTERNALS__ is undefined',
    'Cannot read properties of undefined (reading \'invoke\')',
    '未知操作',
  ])('识别 IPC 不可用错误并回退：%s', async (message) => {
    invokeMock.mockRejectedValue(new Error(message));
    const fallbackAccount = new CloudAccount({
      provider: 'ecloud189',
      accountId: 'fallback-id',
      nickname: 'fallback',
      cred: { cookie: 'c=1' },
      boundAt: new Date(0),
    });
    const fallback = vi.fn(async () => fallbackAccount);
    const account = await loginWithFieldsViaCore('ecloud189', { username: 'u' }, fallback);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(account.accountId).toBe('fallback-id');
  });

  it('业务错误不会被误判为 IPC 不可用', () => {
    expect(isCoreLoginIpcUnavailable(new CloudException('账号或密码错误'))).toBe(false);
    expect(isCoreLoginIpcUnavailable(new CloudSmsRequiredException('u'))).toBe(false);
    expect(isCoreLoginIpcUnavailable(new CloudException('未知操作'))).toBe(true);
    expect(isCoreLoginIpcUnavailable(new CloudException('Cannot read properties of undefined'))).toBe(true);
  });

  it('resend/sendLoginSms 在 IPC 不可用时回退', async () => {
    invokeMock.mockRejectedValue(new Error('window is not defined'));
    const resendFallback = vi.fn(async () => {});
    await resendDeviceSmsViaCore('ecloud189', 'u', resendFallback);
    expect(resendFallback).toHaveBeenCalledTimes(1);

    const sendFallback = vi.fn(async () => {});
    await sendLoginSmsViaCore('mobile139', { phone: '1' }, sendFallback);
    expect(sendFallback).toHaveBeenCalledTimes(1);
  });

  it('result 形态异常不回退', async () => {
    invokeMock.mockResolvedValue(proxyOut({ status: 'ok' }));
    const fallback = vi.fn();
    await expect(
      loginWithFieldsViaCore('ecloud189', { username: 'u' }, fallback),
    ).rejects.toThrow('网盘数据解析失败');
    expect(fallback).not.toHaveBeenCalled();
    expect(() => assertCoreLoginOk({ status: 'account', account: new CloudAccount({
      provider: 'x', accountId: 'x', nickname: 'x', cred: {}, boundAt: new Date(0),
    }) })).toThrow('网盘数据解析失败');
  });
});

describe('provider 薄适配调用 Core', () => {
  it('ecloud provider loginWithFields 走 Core 并返回账号', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({ status: 'account', account: accountPayload }),
    );
    const provider = new Ecloud189Provider();
    const account = await provider.loginWithFields({
      username: '16608240512',
      password: 'pw',
    });
    expect(account.accountId).toBe('16608240512');
    expect(lastReqJson()['provider']).toBe('ecloud189');
    expect(lastReqJson()['op']).toBe('login_with_fields');
  });

  it('mobile139 completeLogin 走 Core 并透传捕获结果', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({
        status: 'account',
        account: { ...accountPayload, provider: 'mobile139' },
      }),
    );
    const provider = new Mobile139Provider();
    const account = await provider.completeLogin({
      cookies: { authorization: 'Basic abc' },
      token: null,
      finalUrl: null,
    });
    expect(account.provider).toBe('mobile139');
    const req = lastReqJson();
    expect(req['op']).toBe('complete_login');
    expect(req['params']).toEqual({
      token: '',
      cookies: { authorization: 'Basic abc' },
    });
  });

  it('thunder completeLogin 走 Core 并把 token 传为字符串', async () => {
    invokeMock.mockResolvedValue(
      proxyOut({ status: 'account', account: { ...accountPayload, provider: 'thunder' } }),
    );
    const provider = new ThunderProvider();
    const account = await provider.completeLogin({
      token: '{"rt":"x"}',
      cookies: {},
      finalUrl: null,
    });
    expect(account.provider).toBe('thunder');
    expect(lastReqJson()['params']).toEqual({ token: '{"rt":"x"}', cookies: {} });
  });
});
