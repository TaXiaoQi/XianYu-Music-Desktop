// 桌面端云盘 provider 登录状态机 → Core 的薄适配层。
//
// 主实现一律经 Tauri `cloud_proxy` 的登录 op（login_with_fields /
// complete_login / submit_sms_code / resend_device_sms / send_login_sms）调用
// Core Rust；TS 仅保留 WebView/capture/字段声明等平台适配。
// 仅当 IPC 不可用（测试环境、旧版宿主缺少登录 op）时，才允许调用各 provider
// 内的薄 fallback 实现，不能反向作为主路径。
import { CloudAccount, CloudException, CloudSmsRequiredException } from '../cloudTypes';
import {
  CoreLoginResult,
  rustCompleteLogin,
  rustLoginWithFields,
  rustResendDeviceSms,
  rustSendLoginSms,
  rustSubmitSmsCode,
} from '../cloudRemote';
import { errorText } from '../../tauri/invoke';

/** 是否为“Core 登录 IPC 不可用”类错误（而非业务错误）。 */
export function isCoreLoginIpcUnavailable(e: unknown): boolean {
  if (e instanceof CloudSmsRequiredException) return false;
  const message = e instanceof CloudException ? e.message : errorText(e);
  const lower = message.toLowerCase();
  return (
    message.includes('__TAURI_INTERNALS__') ||
    lower.includes('tauri_internals') ||
    lower.includes('not implemented') ||
    lower.includes('unknown command') ||
    lower.includes('command not found') ||
    (lower.includes('cloud_proxy') &&
      (lower.includes('not found') ||
        lower.includes('not allowed') ||
        lower.includes('not exist'))) ||
    lower.includes('window is not defined') ||
    lower.includes('cannot read properties of undefined') ||
    lower.includes('cannot read properties of null') ||
    lower.includes('cannot read property') ||
    message.includes('未知操作')
  );
}

function asCloudException(e: unknown): CloudException {
  if (e instanceof CloudException) return e;
  return new CloudException(errorText(e));
}

/** account 结果直接返回；smsRequired 转异常；ok 在需要账号的场景视为数据异常。 */
export function accountFromCoreLoginResult(result: CoreLoginResult): CloudAccount {
  if (result.status === 'account') return result.account;
  if (result.status === 'smsRequired') {
    throw new CloudSmsRequiredException(result.username, result.hint);
  }
  throw new CloudException('网盘数据解析失败');
}

/** ok 结果视为成功；account/smsRequired 在无需账号的场景视为数据异常/异常。 */
export function assertCoreLoginOk(result: CoreLoginResult): void {
  if (result.status === 'ok') return;
  if (result.status === 'smsRequired') {
    throw new CloudSmsRequiredException(result.username, result.hint);
  }
  throw new CloudException('网盘数据解析失败');
}

export async function loginWithFieldsViaCore(
  providerId: string,
  fields: Record<string, string>,
  fallback: () => Promise<CloudAccount>,
): Promise<CloudAccount> {
  try {
    return accountFromCoreLoginResult(await rustLoginWithFields(providerId, fields));
  } catch (e) {
    if (isCoreLoginIpcUnavailable(e)) return fallback();
    throw asCloudException(e);
  }
}

export async function completeLoginViaCore(
  providerId: string,
  captured: { token?: string | null; cookies?: Record<string, string> },
  fallback: () => Promise<CloudAccount>,
): Promise<CloudAccount> {
  try {
    return accountFromCoreLoginResult(await rustCompleteLogin(providerId, captured));
  } catch (e) {
    if (isCoreLoginIpcUnavailable(e)) return fallback();
    throw asCloudException(e);
  }
}

export async function submitSmsCodeViaCore(
  providerId: string,
  username: string,
  smsCode: string,
  fallback: () => Promise<CloudAccount>,
): Promise<CloudAccount> {
  try {
    return accountFromCoreLoginResult(await rustSubmitSmsCode(providerId, username, smsCode));
  } catch (e) {
    if (isCoreLoginIpcUnavailable(e)) return fallback();
    throw asCloudException(e);
  }
}

export async function resendDeviceSmsViaCore(
  providerId: string,
  username: string,
  fallback: () => Promise<void>,
): Promise<void> {
  try {
    assertCoreLoginOk(await rustResendDeviceSms(providerId, username));
  } catch (e) {
    if (isCoreLoginIpcUnavailable(e)) return fallback();
    throw asCloudException(e);
  }
}

export async function sendLoginSmsViaCore(
  providerId: string,
  fields: Record<string, string>,
  fallback: () => Promise<void>,
): Promise<void> {
  try {
    assertCoreLoginOk(await rustSendLoginSms(providerId, fields));
  } catch (e) {
    if (isCoreLoginIpcUnavailable(e)) return fallback();
    throw asCloudException(e);
  }
}
