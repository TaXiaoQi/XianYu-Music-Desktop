// 扫码登录（桌面端二维码 / 手机 App 扫码确认）：生成二维码并轮询，
// 命中后由调用方完成账号写入与后续结算（Auth 页 / 引导账号步共用）。
import { onUnmounted, ref, watch, type Ref } from 'vue';
import QRCode from 'qrcode';

import {
  createQrLoginCode,
  pollQrLoginStatus,
  type AuthMode,
  type QrPollResult,
} from '../../services/auth/authService';

export type LoginMethod = 'password' | 'email' | 'qr';

export interface UseAuthQrLoginOptions {
  mode: Ref<AuthMode>;
  loginMethod: Ref<LoginMethod>;
  onLoggedIn: (result: QrPollResult) => void | Promise<void>;
}

export function useAuthQrLogin(options: UseAuthQrLoginOptions) {
  const { mode, loginMethod, onLoggedIn } = options;

  const qrStatus = ref<'loading' | 'pending' | 'scanned' | 'expired' | 'error' | 'logged'>('loading');
  const qrCode = ref('');
  const qrImage = ref('');
  const qrExpireAt = ref(0);
  const qrError = ref('');

  let qrPollTimer: ReturnType<typeof setInterval> | null = null;

  function stopQrPolling() {
    if (qrPollTimer) {
      clearInterval(qrPollTimer);
      qrPollTimer = null;
    }
  }

  async function startQrLogin() {
    stopQrPolling();
    qrStatus.value = 'loading';
    qrCode.value = '';
    qrImage.value = '';
    qrError.value = '';
    try {
      const { code, expireSeconds } = await createQrLoginCode();
      if (!code) throw new Error('二维码内容为空');
      qrCode.value = code;
      qrExpireAt.value = Date.now() + expireSeconds * 1000;
      qrImage.value = await QRCode.toDataURL(`xianyumusic://tvlogin/${code}`, {
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
      qrStatus.value = 'pending';
      startQrPolling();
    } catch (error) {
      qrStatus.value = 'error';
      qrError.value = error instanceof Error ? error.message : '二维码获取失败，请重试';
    }
  }

  function startQrPolling() {
    stopQrPolling();
    qrPollTimer = setInterval(async () => {
      if (qrStatus.value === 'logged') return;
      if (Date.now() > qrExpireAt.value) {
        qrStatus.value = 'expired';
        stopQrPolling();
        return;
      }
      if (!qrCode.value) return;
      let result: QrPollResult;
      try {
        result = await pollQrLoginStatus(qrCode.value);
      } catch {
        return;
      }
      if (result.status === 'logged_in' && result.token) {
        stopQrPolling();
        qrStatus.value = 'logged';
        await onLoggedIn(result);
      } else if (result.status === 'scanned' && qrStatus.value === 'pending') {
        qrStatus.value = 'scanned';
      } else if (result.status === 'invalid') {
        qrStatus.value = 'expired';
        stopQrPolling();
      }
    }, 2000);
  }

  watch([mode, loginMethod], () => {
    if (mode.value === 'login' && loginMethod.value === 'qr') {
      void startQrLogin();
    } else {
      stopQrPolling();
    }
  });

  onUnmounted(stopQrPolling);

  return {
    qrStatus,
    qrImage,
    qrError,
    startQrLogin,
  };
}
