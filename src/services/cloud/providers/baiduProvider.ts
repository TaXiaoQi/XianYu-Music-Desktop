// 移植自移动端 lib/src/cloud/providers/baidu_provider.dart
// 百度网盘 provider（OAuth 授权登录：内嵌授权窗打开授权页 → 回调跳转
// 被 rust 侧拦截抽 code → completeLogin 交换凭据；分享列表/转存必须带
// 登录态，parseShareLink 内直接读本地绑定凭据；业务一律经 cloudRemote
// 桥转发内嵌 Rust）。

import { CloudCredentialsStore } from '../cloudCredentialsStore';
import { encodeQueryComponent, cloudGet, cookieHeader } from '../cloudHttp';
import { CloudProvider } from '../cloudProvider';
import { rustDirectLink, rustListDir, rustParseShare, rustSearchFiles, rustTransferShare, rustValidate } from '../cloudRemote';
import {
  CloudAccount,
  CloudCaptureResult,
  CloudCaptureRule,
  CloudDirectLink,
  CloudException,
  CloudFile,
  CloudListResult,
  CloudLoginKind,
  CloudShareParse,
} from '../cloudTypes';
import { md5Hex } from './httpLoginSupport';
import { completeLoginViaCore } from './coreLoginSupport';

// 统一移动 UA：网页 Cookie 轨的会话与签发环境 UA 绑定（对齐 Mobile 全量版）。
const UA =
  'Mozilla/5.0 (Linux; Android 13; M2102K1C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

// 开放平台 OAuth 授权页仅保留平台 UI 链接配置；客户端不再持有 client_secret，
// 完整登录流程对齐 Mobile 全量版（Cookie 轨 + 已有 access_token 手填）。
const OAUTH_CLIENT_ID = 'JjhLTPweQ6XbEwzwXCWc1jrMcbJRXG5v';
const OAUTH_REDIRECT_URI = 'https://xianyu-music.github.io/oauth/baidu';

function parseBaiduCookieJson(raw: string): Record<string, string> | null {
  const t = raw.trim();
  if (!t.startsWith('[') && !t.startsWith('{')) return null;
  let dec: unknown;
  try {
    dec = JSON.parse(t);
  } catch {
    return null;
  }
  const decMap =
    typeof dec === 'object' && dec !== null && !Array.isArray(dec)
      ? (dec as Record<string, unknown>)
      : null;
  if (decMap && !Array.isArray(decMap['cookies'])) {
    // 平面对象 {"BDUSS": "...", ...}
    const pairs: Record<string, string> = {};
    for (const [k, v] of Object.entries(decMap)) {
      if (v != null) pairs[k] = String(v);
    }
    return pairs;
  }
  const items: unknown[] = Array.isArray(dec)
    ? dec
    : Array.isArray(decMap?.['cookies'])
      ? (decMap!['cookies'] as unknown[])
      : [];
  const pairs: Record<string, string> = {};
  for (const e of items) {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) continue;
    const rec = e as Record<string, unknown>;
    const k = String(rec['name'] ?? rec['key'] ?? '');
    const v = String(rec['value'] ?? '');
    if (k !== '' && v !== '' && v !== 'undefined') pairs[k] = v;
  }
  return pairs;
}

function parseBaiduCookiePlain(raw: string): Record<string, string> | null {
  const pairs: Record<string, string> = {};
  for (const piece of raw.split(/[;\n\r]/)) {
    const p = piece.trim();
    if (p === '') continue;
    const eq = p.indexOf('=');
    const i = eq >= 0 ? eq : p.indexOf(':');
    if (i <= 0) continue;
    const k = p.substring(0, i).trim();
    const v = p.substring(i + 1).trim();
    if (/^[A-Za-z0-9_]+$/.test(k) && v !== '') pairs[k] = v;
  }
  return pairs;
}

function parseBaiduCookieInput(raw: string): Record<string, string> | null {
  const pairs = parseBaiduCookieJson(raw) ?? parseBaiduCookiePlain(raw);
  if (pairs == null || !Object.prototype.hasOwnProperty.call(pairs, 'BDUSS')) return null;
  return pairs;
}

export class BaiduProvider extends CloudProvider {
  override get id(): string {
    return 'baidu';
  }

  override get displayName(): string {
    return '百度网盘';
  }

  override get rootPath(): string {
    return '/';
  }

  override get loginKind(): CloudLoginKind {
    return CloudLoginKind.QrCode;
  }

  /** OAuth 网页授权页（授权登录次通道；扫码不可用时的替代）。 */
  override get oauthAuthorizeUrl(): string {
    return (
      'https://openapi.baidu.com/oauth/2.0/authorize' +
      '?response_type=code' +
      `&client_id=${encodeURIComponent(OAUTH_CLIENT_ID)}` +
      `&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT_URI)}` +
      '&scope=basic,netdisk&display=page'
    );
  }

  override get directLinkTtl(): number {
    return 8 * 60 * 60 * 1000;
  }

  // 内置网页登录（实验通道，2026-11-04）：移动 UA WebView 打开网页版
  // 网盘，原生抓 BDUSS 走 Cookie 轨——绕开 OAuth 轨的沙箱下载限制。
  // 依据 baidu.rs 实测规律「移动 UA 对 WebView 与浏览器种下的 Cookie 均
  // 兼容」；旧结论「WebView 会话 BDUSS 系统性拒绝(-6)」是否仍然成立，
  // 由绑定后 validate/列表实测判定。UA 必须与 rust 网页通道 UA 一致。
  private static readonly WEB_LOGIN_UA = UA;

  override get webviewLoginUrl(): string {
    return 'https://pan.baidu.com/';
  }

  override get captureRule(): CloudCaptureRule {
    return new CloudCaptureRule({
      // BDUSS/STOKEN 种在 .baidu.com，经 pan.baidu.com 域即可原生读取
      cookieDomains: ['pan.baidu.com', 'wappass.baidu.com'],
      // 登录态锚：一次性登录 profile 里 BDUSS 出现即登录完成
      requiredCookies: ['BDUSS'],
      finalCookies: ['STOKEN'],
      userAgent: BaiduProvider.WEB_LOGIN_UA,
      // 移动版页面竖排，480 宽窗足够；高 680 容纳登录表单/二维码
      windowWidth: 480,
      windowHeight: 680,
    });
  }

  private get _webHeaders(): Record<string, string> {
    return {
      'User-Agent': UA,
      Referer: 'https://pan.baidu.com/',
    };
  }

  // ── 登录（完整流程对齐 Mobile 全量版：Cookie 轨 + access_token 手填）──

  // 手填通道分型：
  // - Cookie（含 BDUSS）→ Cookie 轨凭据；
  // - at: 前缀 access_token / token JSON（含 access_token）→ OAuth 轨凭据；
  // - 授权 code / refresh_token 换票已停用（客户端不持有 client_secret）。
  // 昵称/uid 尽力取，失败则显示名 + 哈希兜底。
  override async completeLogin(captured: CloudCaptureResult): Promise<CloudAccount> {
    return completeLoginViaCore(
      this.id,
      { token: captured.token, cookies: captured.cookies },
      () => this._fallbackCompleteLogin(captured),
    );
  }

  /** IPC 不可用/测试环境 fallback（非主实现，语义对齐 Mobile 全量版）。 */
  private async _fallbackCompleteLogin(captured: CloudCaptureResult): Promise<CloudAccount> {
    let raw = captured.token ?? '';
    if (raw === '') {
      const c = captured.cookies;
      if (Object.keys(c).length === 0) {
        throw new CloudException('未捕获到授权凭据，请重试');
      }
      raw = Object.entries(c)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    // 手填 Cookie：含 BDUSS 的网盘 Cookie 直接落库为 Cookie 轨凭据。
    const cookiePairs = parseBaiduCookieInput(raw);
    if (cookiePairs != null) {
      let nickname = this.displayName;
      const accountId = (await md5Hex(cookiePairs['BDUSS']!)).substring(0, 12);
      // 昵称尽力取：抓 disk/main 页面内嵌用户信息 JSON 段的 "username":"..."。
      try {
        const resp = await cloudGet('https://pan.baidu.com/disk/main', {
          headers: {
            ...this._webHeaders,
            Cookie: cookieHeader(cookiePairs),
          },
        });
        if (resp.isOk) {
          const m = /"username":"([^"]{1,64})"/.exec(resp.body);
          const name = m?.[1] ?? '';
          if (name !== '') nickname = name;
        }
      } catch {
        // 昵称拿不到不影响绑定。
      }
      return new CloudAccount({
        provider: this.id,
        accountId,
        nickname,
        cred: cookiePairs,
        boundAt: new Date(),
      });
    }

    // 手填兼容：含 access_token 的完整 token JSON 或 `at:` 前缀 token 可直接落库。
    let parsed: Record<string, unknown> | null = null;
    try {
      const dec: unknown = JSON.parse(raw);
      if (typeof dec === 'object' && dec !== null && !Array.isArray(dec)) {
        parsed = dec as Record<string, unknown>;
      }
    } catch {
      // 非 JSON 裸串，后续按不支持处理。
    }
    const rawAccess = parsed?.['access_token'];
    let accessToken = rawAccess == null ? null : String(rawAccess);
    const rawRefresh = parsed?.['refresh_token'];
    const refreshToken = rawRefresh == null ? null : String(rawRefresh);
    if (raw.startsWith('at:') && accessToken == null) {
      accessToken = raw.substring(3);
    }
    if (accessToken == null || accessToken === '') {
      throw new CloudException('百度 OAuth 授权已停用，请改用 Cookie 登录');
    }

    // uinfo：昵称 + 百度数字 uid（账号标识；refresh_token 每次授权会轮换）。
    let uid = '';
    let nickname = '';
    try {
      const info = await cloudGet(
        'https://pan.baidu.com/rest/2.0/xpan/nas?method=uinfo' +
          `&access_token=${encodeQueryComponent(accessToken)}`,
        { headers: this._webHeaders },
      );
      const dec: unknown = JSON.parse(info.body);
      if (typeof dec === 'object' && dec !== null && !Array.isArray(dec)) {
        const j = dec as Record<string, unknown>;
        uid = String(j['baidu_id'] ?? j['uk'] ?? '');
        nickname = String(j['netdisk_name'] ?? j['name'] ?? '');
      }
    } catch {
      // 昵称拿不到不影响绑定。
    }
    const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    return new CloudAccount({
      provider: this.id,
      accountId: uid !== '' ? uid : (await md5Hex(accessToken)).substring(0, 12),
      nickname: nickname !== '' ? nickname : this.displayName,
      cred: {
        accessToken,
        ...(refreshToken != null && refreshToken !== '' ? { refreshToken } : {}),
        accessExpireMs: String(expiresAt),
      },
      boundAt: new Date(),
    });
  }

  // ── 业务（rust 桥转发）─────────────────────────────────

  override async validate(cred: Record<string, string>): Promise<boolean> {
    return rustValidate(this.id, cred);
  }

  override async listDir(
    cred: Record<string, string>,
    path: string,
    cursor?: string | null,
  ): Promise<CloudListResult> {
    return rustListDir(this.id, cred, path, cursor);
  }

  override get supportsSearch(): boolean {
    return true;
  }

  override async searchFiles(
    cred: Record<string, string>,
    keyword: string,
    cursor?: string | null,
  ): Promise<CloudListResult> {
    return rustSearchFiles(this.id, cred, keyword, cursor);
  }

  override async parseShareLink(url: string, pwd: string | null): Promise<CloudShareParse> {
    // 解析需登录态（BDUSS）；未绑定账号时在此抛出，行为与原实现一致。
    const cred = await this._soleCredOrThrow();
    return rustParseShare(this.id, url, pwd, cred);
  }

  override async transferShareFiles(
    cred: Record<string, string>,
    share: CloudShareParse,
  ): Promise<CloudFile[]> {
    return rustTransferShare(this.id, cred, share);
  }

  override async getDirectLink(cred: Record<string, string>, file: CloudFile): Promise<CloudDirectLink> {
    return rustDirectLink(this.id, cred, file);
  }

  /** 分享列表/转存需要登录态；未绑定直接报。 */
  private async _soleCredOrThrow(): Promise<Record<string, string>> {
    const cred = await CloudCredentialsStore.instance.soleCredFor(this.id);
    if (cred == null) throw new CloudException('请先绑定百度网盘');
    return cred;
  }
}
