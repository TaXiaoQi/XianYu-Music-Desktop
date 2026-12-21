import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useI18n } from '../../../features/i18n';
import { useToast } from '../../../composables/toast';
import { cloudProviders, cloudProviderById } from '../../../services/cloud/cloudRegistry';
import { CloudCredentialsStore } from '../../../services/cloud/cloudCredentialsStore';
import {
  CloudAccount,
  CloudCaptureResult,
  CloudLoginField,
  CloudLoginKind,
} from '../../../services/cloud/cloudTypes';
import type { CloudProvider } from '../../../services/cloud/cloudProvider';
import { CloudSmsRequiredException } from '../../../services/cloud/cloudTypes';
import { tauriInvoke, errorText } from '../../../services/tauri/invoke';

/**
 * 网盘设置 · 账号绑定与登录通道编排：
 * 凭据列表、表单/短信校验/Cookie 粘贴/Token 粘贴/OAuth 授权窗/WebView 窗口登录与解绑确认。
 */
export function useCloudBindManagement() {
  const { t } = useI18n();
  const { showToast } = useToast();

  // ── 绑定管理 ──────────────────────────────────────────────

  const accountsMap = ref<Record<string, CloudAccount[]>>({});
  const selectedProviderId = ref('');
  const loginValues = ref<Record<string, string>>({});
  const loginBusy = ref(false);
  const smsCooldown = ref(0);
  const smsPromptFor = ref('');
  const smsPromptCode = ref('');
  // 弹窗内「发送验证码」：打开时不自动发码，点击按钮手动触发，60 秒冷却。
  const smsResendCooldown = ref(0);
  const smsResendBusy = ref(false);
  // 弹窗说明文案（139 等主动短信登录盘由 provider 下发 hint，天翼用默认）。
  const smsPromptHint = ref('');
  let smsResendTimer: ReturnType<typeof setInterval> | null = null;
  let smsTimer: ReturnType<typeof setInterval> | null = null;

  const closeSmsPrompt = () => {
    smsPromptFor.value = '';
    smsPromptCode.value = '';
    smsPromptHint.value = '';
    if (smsResendTimer) {
      clearInterval(smsResendTimer);
      smsResendTimer = null;
    }
    smsResendCooldown.value = 0;
    smsResendBusy.value = false;
  };

  const selectedProvider = computed<CloudProvider | null>(() => cloudProviderById(selectedProviderId.value));

  // 双通道盘（smsPassword/httpPassword 表单 + webviewCookie Cookie 粘贴兜底，
  // 如 139）：绑定弹窗内互相切换；单通道盘按 loginKind 直接渲染。
  const bindFormMode = ref<'fields' | 'cookie'>('fields');
  // optional 字段展开态（多通道二选一，如 139 服务密码；折叠时不参与必填）。
  const loginExpanded = ref<Record<string, boolean>>({});
  const supportsBothBindModes = (p: CloudProvider): boolean => p.loginFields.length > 0 && p.captureRule != null;
  const fieldCollapsed = (f: CloudLoginField): boolean =>
    !!f.optional && !!f.switchLabel && !loginExpanded.value[f.key];
  const collapseField = (f: CloudLoginField) => {
    loginValues.value[f.key] = '';
    loginExpanded.value[f.key] = false;
  };

  const refreshAccounts = async () => {
    const map: Record<string, CloudAccount[]> = {};
    for (const p of cloudProviders) {
      map[p.id] = await CloudCredentialsStore.instance.accountsFor(p.id);
    }
    accountsMap.value = map;
  };

  const boundAccountsFlat = computed(() => {
    const out: Array<{ provider: CloudProvider; account: CloudAccount }> = [];
    for (const p of cloudProviders) {
      for (const a of accountsMap.value[p.id] ?? []) {
        out.push({ provider: p, account: a });
      }
    }
    return out;
  });

  const boundCountOf = (providerId: string) => (accountsMap.value[providerId] ?? []).length;

  const sendSms = async () => {
    const provider = selectedProvider.value;
    if (!provider || smsCooldown.value > 0 || loginBusy.value) return;
    try {
      await provider.sendLoginSms(loginValues.value);
      showToast(t('cloud.smsSent'), 'success');
      smsCooldown.value = 60;
      if (smsTimer) clearInterval(smsTimer);
      smsTimer = setInterval(() => {
        smsCooldown.value -= 1;
        if (smsCooldown.value <= 0 && smsTimer) {
          clearInterval(smsTimer);
          smsTimer = null;
        }
      }, 1000);
    } catch (e) {
      showToast(errorText(e), 'error');
    }
  };

  const submitLogin = async () => {
    const provider = selectedProvider.value;
    if (!provider || loginBusy.value) return;
    loginBusy.value = true;
    try {
      const account = await provider.loginWithFields(loginValues.value);
      await CloudCredentialsStore.instance.saveAccount(account);
      showToast(t('cloud.bindSuccess'), 'success');
      selectedProviderId.value = '';
      loginValues.value = {};
      await refreshAccounts();
    } catch (e) {
      if (e instanceof CloudSmsRequiredException) {
        // 风控要求设备短信二次校验：暂存会话，弹窗收码续登；发码由弹窗内按钮手动触发。
        smsPromptFor.value = e.username;
        smsPromptCode.value = '';
        smsPromptHint.value = e.hint ?? '';
        smsResendCooldown.value = 0;
        smsResendBusy.value = false;
        return;
      }
      showToast(errorText(e), 'error');
    } finally {
      loginBusy.value = false;
    }
  };

  /** 验证码弹窗「发送验证码」：手动触发设备二次校验发码，60 秒冷却。 */
  const resendDeviceSmsCode = async () => {
    const provider = selectedProvider.value;
    if (!provider || smsResendBusy.value || smsResendCooldown.value > 0) return;
    smsResendBusy.value = true;
    try {
      await provider.resendDeviceSms(smsPromptFor.value);
      showToast(t('cloud.smsSent'), 'success');
      smsResendCooldown.value = 60;
      if (smsResendTimer) clearInterval(smsResendTimer);
      smsResendTimer = setInterval(() => {
        smsResendCooldown.value -= 1;
        if (smsResendCooldown.value <= 0 && smsResendTimer) {
          clearInterval(smsResendTimer);
          smsResendTimer = null;
        }
      }, 1000);
    } catch (e) {
      showToast(errorText(e), 'error');
    } finally {
      smsResendBusy.value = false;
    }
  };

  /** 验证码弹窗确认：提交设备二次校验完成绑定。 */
  const confirmSmsCode = async () => {
    const provider = selectedProvider.value;
    const code = smsPromptCode.value.trim();
    if (!provider || code === '' || loginBusy.value) return;
    loginBusy.value = true;
    try {
      const account = await provider.submitSmsCode(smsPromptFor.value, code);
      await CloudCredentialsStore.instance.saveAccount(account);
      showToast(t('cloud.bindSuccess'), 'success');
      smsPromptFor.value = '';
      smsPromptCode.value = '';
      selectedProviderId.value = '';
      loginValues.value = {};
      await refreshAccounts();
    } catch (e) {
      showToast(errorText(e), 'error');
    } finally {
      loginBusy.value = false;
    }
  };

  // 绑定弹窗（DialogSurface）：关闭走 200ms 退场动画，与 ModernModal 一致
  const bindDialogLeaving = ref(false);
  let bindDialogSettleTimer: ReturnType<typeof setTimeout> | null = null;

  const openBind = (p: CloudProvider) => {
    selectedProviderId.value = p.id;
    loginValues.value = {};
    loginExpanded.value = {};
    bindFormMode.value = 'fields';
    bindDialogLeaving.value = false;
  };

  const closeBindDialog = () => {
    if (bindDialogLeaving.value) return;
    bindDialogLeaving.value = true;
    closeOauthCodeListener();
    closeWebviewLoginListener();
    // 登录窗还开着（等待捕获中）就一并关掉（窗口不存在时 no-op）
    if (webviewLoginBusy.value) {
      webviewLoginBusy.value = false;
      void tauriInvoke('close_webview_login_window').catch(() => {});
    }
    if (bindDialogSettleTimer) clearTimeout(bindDialogSettleTimer);
    bindDialogSettleTimer = setTimeout(() => {
      selectedProviderId.value = '';
      bindDialogLeaving.value = false;
      bindDialogSettleTimer = null;
    }, 200);
  };

  // ── Cookie 粘贴登录（webviewCookie 范式盘的桌面端替代） ─────────
  // 用户在浏览器登录网页版后复制 Cookie 串粘贴进来，复用 provider 的
  // completeLogin（凭据校验/账号构建与移动端 WebView 捕获同一条链路）。

  const cookieInput = ref('');
  const cookieLoginBusy = ref(false);

  const parseCookieHeader = (raw: string): Record<string, string> => {
    // 浏览器导出插件的 JSON 形态：数组 [{name,value},…] / {cookies:[…]} /
    // 平面对象 {name:value}；非法 JSON 落回 k=v 文本解析
    const t = raw.trim();
    if (t.startsWith('[') || t.startsWith('{')) {
      try {
        const dec = JSON.parse(t) as unknown;
        const items = Array.isArray(dec)
          ? dec
          : Array.isArray((dec as { cookies?: unknown[] })?.cookies)
            ? (dec as { cookies: unknown[] }).cookies
            : null;
        const out: Record<string, string> = {};
        if (items) {
          for (const e of items) {
            const k = String((e as { name?: unknown; key?: unknown })?.name ??
              (e as { key?: unknown })?.key ?? '');
            const v = String((e as { value?: unknown })?.value ?? '');
            if (k && v && v !== 'undefined') out[k] = v;
          }
          return out;
        }
        for (const [k, v] of Object.entries(dec as Record<string, unknown>)) {
          if (typeof v === 'string') out[k] = v;
        }
        return out;
      } catch {
        // 落回文本解析
      }
    }
    const out: Record<string, string> = {};
    for (const part of raw.split(/;\s*/)) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k && v) out[k] = v;
    }
    return out;
  };

  const submitCookieLogin = async () => {
    const provider = selectedProvider.value;
    const raw = cookieInput.value.trim();
    if (!provider || raw === '' || cookieLoginBusy.value) return;
    cookieLoginBusy.value = true;
    try {
      const cookies = parseCookieHeader(raw);
      const account = await provider.completeLogin(new CloudCaptureResult({ cookies }));
      await CloudCredentialsStore.instance.saveAccount(account);
      showToast(t('cloud.bindSuccess'), 'success');
      cookieInput.value = '';
      selectedProviderId.value = '';
      await refreshAccounts();
    } catch (e) {
      showToast(errorText(e), 'error');
    } finally {
      cookieLoginBusy.value = false;
    }
  };

  // webviewToken 范式（阿里/迅雷/微云）粘贴 Token 登录：用户在浏览器登录
  // 网页版后从开发者工具复制登录凭据（JSON 或裸 token），复用 provider 的
  // completeLogin（与移动端 WebView 捕获同一条账号构建链路）。
  const tokenInput = ref('');
  const tokenLoginBusy = ref(false);

  const submitTokenLogin = async () => {
    const provider = selectedProvider.value;
    const raw = tokenInput.value.trim();
    if (!provider || raw === '' || tokenLoginBusy.value) return;
    tokenLoginBusy.value = true;
    try {
      const account = await provider.completeLogin(new CloudCaptureResult({ token: raw }));
      await CloudCredentialsStore.instance.saveAccount(account);
      showToast(t('cloud.bindSuccess'), 'success');
      tokenInput.value = '';
      selectedProviderId.value = '';
      await refreshAccounts();
    } catch (e) {
      showToast(errorText(e), 'error');
    } finally {
      tokenLoginBusy.value = false;
    }
  };

  // ── OAuth 授权登录（QrCode 范式盘当前唯一登录通道，如百度） ──────
  // 点主按钮直接打开内嵌授权窗（rust open_oauth_login_window）：独立
  // WebView 加载 provider.oauthAuthorizeUrl，授权完成 302 到注册回调
  // （github.io，页面不可达）时 rust 侧 on_navigation 在加载前拦截抽 code
  // emit 回来，自动完成绑定并关窗——用户全程看不到 404，零复制粘贴。

  const oauthBusy = ref(false);

  const OAUTH_CODE_EVENT = 'oauth-login-code';
  let oauthCodeUnlisten: UnlistenFn | null = null;

  const closeOauthCodeListener = () => {
    if (oauthCodeUnlisten) {
      oauthCodeUnlisten();
      oauthCodeUnlisten = null;
    }
  };

  const openAuthorizePage = async () => {
    const provider = selectedProvider.value;
    if (!provider?.oauthAuthorizeUrl || oauthBusy.value) return;
    // 先注册监听再开窗，避免 code 早于监听就绪的竞态
    closeOauthCodeListener();
    oauthBusy.value = true;
    try {
      oauthCodeUnlisten = await listen<string>(OAUTH_CODE_EVENT, (e) => {
        closeOauthCodeListener();
        oauthBusy.value = false;
        const code = (e.payload ?? '').trim();
        if (code === '') return;
        // rust 侧不在导航回调栈里关窗（防主线程卡死），由这里收尾
        void tauriInvoke('close_oauth_login_window').catch(() => {});
        tokenInput.value = code;
        void submitTokenLogin();
      });
      await tauriInvoke('open_oauth_login_window', {
        url: provider.oauthAuthorizeUrl,
        event: OAUTH_CODE_EVENT,
      });
    } catch (e) {
      closeOauthCodeListener();
      showToast(errorText(e), 'error');
    } finally {
      oauthBusy.value = false;
    }
  };

  // ── WebView 窗口登录（webviewToken/webviewCookie 范式盘的桌面直连通道）──
  // rust open_webview_login_window：独立 WebView 打开 provider.webviewLoginUrl。
  // token 型盘注入 pollScript 轮询登录凭据；cookie 型盘后台轮询原生 Cookie
  // 等齐登录态锚（httpOnly 也能拿到，夸克/UC 命中后驱动落地页补签发
  // __puus）。命中即 emit {providerId, kind, value}——校验 providerId 后走
  // completeLogin 完成绑定并关窗，粘贴框保留兜底。微云规则不可靠（无
  // pollScript/cookie 域）不展示该通道。

  const WEBVIEW_LOGIN_EVENT = 'webview-login-capture';
  const webviewLoginBusy = ref(false);
  let webviewLoginUnlisten: UnlistenFn | null = null;

  /** 是否具备窗口登录通道：有登录 URL 且规则可判定完成（token 型有
   *  pollScript / cookie 型有轮询域+登录态锚）。 */
  const supportsWebviewLogin = (p: CloudProvider): boolean => {
    const rule = p.captureRule;
    if (p.webviewLoginUrl === '' || !rule) return false;
    if (rule.pollScript != null && rule.pollScript !== '') return true;
    return rule.cookieDomains.length > 0 && rule.requiredCookies.length > 0;
  };

  const closeWebviewLoginListener = () => {
    if (webviewLoginUnlisten) {
      webviewLoginUnlisten();
      webviewLoginUnlisten = null;
    }
  };

  /** 打开内嵌 WebView 登录窗。capture 为 CloudCaptureRule 的 JSON 投影。 */
  const openWebviewLoginWindow = async () => {
    const provider = selectedProvider.value;
    if (!provider || webviewLoginBusy.value || !supportsWebviewLogin(provider)) return;
    const rule = provider.captureRule!;
    // 先注册监听再开窗，避免凭据早于监听就绪的竞态
    closeWebviewLoginListener();
    webviewLoginBusy.value = true;
    try {
      webviewLoginUnlisten = await listen<{ providerId: string; kind: 'token' | 'cookies'; value: string }>(
        WEBVIEW_LOGIN_EVENT,
        (e) => {
          const payload = e.payload;
          if (!payload || payload.providerId !== selectedProviderId.value) return;
          closeWebviewLoginListener();
          webviewLoginBusy.value = false;
          // rust 侧不在导航/轮询栈里关窗，由这里收尾
          void tauriInvoke('close_webview_login_window').catch(() => {});
          void (async () => {
            try {
              const target = selectedProvider.value;
              if (!target) return;
              const captured =
                payload.kind === 'token'
                  ? new CloudCaptureResult({ token: payload.value })
                  : new CloudCaptureResult({ cookies: JSON.parse(payload.value) as Record<string, string> });
              const account = await target.completeLogin(captured);
              await CloudCredentialsStore.instance.saveAccount(account);
              showToast(t('cloud.bindSuccess'), 'success');
              tokenInput.value = '';
              cookieInput.value = '';
              selectedProviderId.value = '';
              await refreshAccounts();
            } catch (err) {
              showToast(errorText(err), 'error');
            }
          })();
        },
      );
      await tauriInvoke('open_webview_login_window', {
        providerId: provider.id,
        url: provider.webviewLoginUrl,
        event: WEBVIEW_LOGIN_EVENT,
        // null 归一：rust 侧字段是 String/Vec 非 Option，null 会拒收
        // （token 型盘的 postLoginUrl/requiredCookies 等默认 null/缺省）。
        captureJson: JSON.stringify({
          pollScript: rule.pollScript ?? '',
          pollIntervalMs: rule.pollIntervalMs ?? 500,
          cookieDomains: rule.cookieDomains ?? [],
          requiredCookies: rule.requiredCookies ?? [],
          finalCookies: rule.finalCookies ?? [],
          postLoginUrl: rule.postLoginUrl ?? '',
          scrollToRight: rule.scrollToRight === true,
          forceScrollable: rule.forceScrollable === true,
          windowWidth: rule.windowWidth ?? 0,
          windowHeight: rule.windowHeight ?? 0,
          userAgent: rule.userAgent ?? '',
        }),
      });
    } catch (e) {
      closeWebviewLoginListener();
      showToast(errorText(e), 'error');
    } finally {
      webviewLoginBusy.value = false;
    }
  };

  // 解绑确认走 ModernModal 弹窗（复用桌面端通用确认弹窗，对齐移动端交互）
  const unbindConfirmShown = ref(false);
  const unbindConfirmTarget = ref<{ provider: CloudProvider; account: CloudAccount } | null>(null);

  const requestUnbind = (p: CloudProvider, a: CloudAccount) => {
    unbindConfirmTarget.value = { provider: p, account: a };
    unbindConfirmShown.value = true;
  };

  const unbindConfirmText = computed(() => {
    const target = unbindConfirmTarget.value;
    if (!target) return '';
    const name = target.account.nickname || target.account.accountId;
    return t('cloud.unbindConfirmText', { name, provider: target.provider.displayName });
  });

  const confirmUnbind = () => {
    const target = unbindConfirmTarget.value;
    unbindConfirmShown.value = false;
    unbindConfirmTarget.value = null;
    if (!target) return;
    void (async () => {
      await CloudCredentialsStore.instance.removeAccount(target.provider.id, target.account.accountId);
      showToast(t('cloud.unbindSuccess'), 'success');
      if (selectedProviderId.value === target.provider.id) selectedProviderId.value = '';
      await refreshAccounts();
    })();
  };

  /** 绑定弹窗主按钮可用性：按登录范式/当前表单通道取对应 busy/填写状态。
   *  QrCode 盘（百度）双通道：任一通道忙碌即禁用。 */
  const bindSubmitDisabled = computed(() => {
    const p = selectedProvider.value;
    if (!p) return true;
    switch (p.loginKind) {
      case CloudLoginKind.WebviewToken:
        return tokenLoginBusy.value || tokenInput.value.trim() === '';
      case CloudLoginKind.WebviewCookie:
        return cookieLoginBusy.value || cookieInput.value.trim() === '';
      case CloudLoginKind.QrCode:
        // 底部「登录」只提交 Cookie 粘贴轨；授权窗由顶部主按钮自管 busy
        return cookieLoginBusy.value || cookieInput.value.trim() === '';
      default:
        return bindFormMode.value === 'cookie'
          ? cookieLoginBusy.value || cookieInput.value.trim() === ''
          : loginBusy.value;
    }
  });

  /** 绑定弹窗主按钮动作：按登录范式分发（QrCode 盘底部「登录」固定走
   *  Cookie 粘贴轨；授权窗由弹窗顶部主按钮直开）。 */
  function bindSubmit() {
    const p = selectedProvider.value;
    if (!p) return;
    if (p.loginKind === CloudLoginKind.WebviewToken) void submitTokenLogin();
    else if (p.loginKind === CloudLoginKind.WebviewCookie) void submitCookieLogin();
    else if (p.loginKind === CloudLoginKind.QrCode) void submitCookieLogin();
    else if (bindFormMode.value === 'cookie') void submitCookieLogin();
    else void submitLogin();
  }

  let unsubCreds: (() => void) | null = null;

  onMounted(() => {
    void refreshAccounts();
    // 凭据落盘即刷新：登录同步后台导入绑定后，面板无需重开即跟随
    unsubCreds = CloudCredentialsStore.instance.subscribe(() => {
      void refreshAccounts();
    });
  });

  onBeforeUnmount(() => {
    unsubCreds?.();
    if (smsTimer) clearInterval(smsTimer);
    closeOauthCodeListener();
    closeWebviewLoginListener();
    if (bindDialogSettleTimer) clearTimeout(bindDialogSettleTimer);
  });

  return {
    accountsMap,
    selectedProviderId,
    selectedProvider,
    bindFormMode,
    loginValues,
    loginExpanded,
    loginBusy,
    smsCooldown,
    smsPromptFor,
    smsPromptCode,
    smsResendCooldown,
    smsResendBusy,
    smsPromptHint,
    closeSmsPrompt,
    supportsBothBindModes,
    fieldCollapsed,
    collapseField,
    refreshAccounts,
    boundAccountsFlat,
    boundCountOf,
    sendSms,
    submitLogin,
    resendDeviceSmsCode,
    confirmSmsCode,
    bindDialogLeaving,
    openBind,
    closeBindDialog,
    cookieInput,
    cookieLoginBusy,
    parseCookieHeader,
    submitCookieLogin,
    tokenInput,
    tokenLoginBusy,
    submitTokenLogin,
    oauthBusy,
    openAuthorizePage,
    webviewLoginBusy,
    supportsWebviewLogin,
    openWebviewLoginWindow,
    unbindConfirmShown,
    unbindConfirmTarget,
    requestUnbind,
    unbindConfirmText,
    confirmUnbind,
    bindSubmitDisabled,
    bindSubmit,
  };
}
