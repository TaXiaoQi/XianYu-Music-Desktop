import { authApi } from '../tauri/authApi';
import { logApplicationEvent } from '../applicationLogger';
import {
  getAuthToken,
  triggerAccountExpired,
} from './authSession';
import type { ApiEnvelope, SignedRequestOptions } from './authTypes';
import { errorText } from '../tauri/invoke';
import { asRawRecord } from '../domain/pluginRawData';
import { warnBoundaryIssue } from '../../utils/boundaryDiagnostics';

export function parseApiEnvelope<T>(raw: unknown): ApiEnvelope<T> {
  const record = asRawRecord(raw);
  if (!record) {
    warnBoundaryIssue('authHttp', '接口响应不是普通对象', raw);
    throw new Error('无效的接口响应');
  }
  const rawCode = record.code;
  const code = typeof rawCode === 'number' ? rawCode : Number(rawCode);
  if (!Number.isFinite(code)) {
    warnBoundaryIssue('authHttp', '接口响应 code 非有效数字，已归零', rawCode);
  }
  if (record.msg != null && typeof record.msg !== 'string') {
    warnBoundaryIssue('authHttp', '接口响应 msg 非字符串，已忽略', record.msg);
  }
  return {
    code: Number.isFinite(code) ? code : 0,
    msg: typeof record.msg === 'string' ? record.msg : '',
    data: record.data as T,
  };
}


const DEFAULT_OUTER_TIMEOUT_MS = 30_000;

const SESSION_EXPIRED_MSG_RE = /登录状态已失效|登录已过期|登录状态与账号不匹配/;

function isSessionExpiredEnvelope(payload: ApiEnvelope<unknown>): boolean {
  return payload.code === 401 && SESSION_EXPIRED_MSG_RE.test(payload?.msg ?? '');
}

export async function requestEnvelope<T>(
  action: string,
  body: Record<string, unknown>,
  fetchTimeoutMs?: number,
  skipToken = false,
): Promise<ApiEnvelope<T>> {
  const finalBody: Record<string, unknown> = { ...body };
  const cachedToken = getAuthToken();
  if (!skipToken && cachedToken && !('token' in finalBody)) {
    finalBody.token = cachedToken;
  }
  const payload = parseApiEnvelope<T>(
    await authApi.authedRequest(action, finalBody, fetchTimeoutMs),
  );
  if (!skipToken && isSessionExpiredEnvelope(payload)) {
    triggerAccountExpired();
  }
  return payload;
}

export async function requestAction<T>(
  action: string,
  body: Record<string, unknown>,
  fetchTimeoutMs?: number,
  skipToken = false,
): Promise<T> {
  let payload: ApiEnvelope<T>;
  try {
    payload = await requestEnvelope<T>(action, body, fetchTimeoutMs, skipToken);
  } catch (error) {
    logApplicationEvent(
      'error',
      '网络请求',
      'signedRequest',
      `action=${action} ${errorText(error)}`,
    );
    throw error;
  }
  if (Number(payload.code) !== 200) {
    logApplicationEvent(
      'error',
      '网络请求',
      'signedRequest',
      `action=${action} code=${payload.code} ${payload.msg || ''}`.trimEnd(),
    );
    throw new Error(payload.msg || `请求失败（code ${payload.code}）`);
  }
  return payload.data ?? ({} as T);
}

export async function signedRequest<T>(
  action: string,
  body: Record<string, unknown>,
  options?: SignedRequestOptions,
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_OUTER_TIMEOUT_MS;
  const fetchTimeoutMs = options?.fetchTimeoutMs;
  const skipToken = options?.skipToken === true;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`请求超时（${timeoutMs / 1000}s），action=${action}`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      requestAction<T>(action, body, fetchTimeoutMs, skipToken),
      timeoutPromise,
    ]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}