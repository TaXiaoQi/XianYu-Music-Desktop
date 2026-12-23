// 移植自移动端 lib/src/cloud/providers/quark_uc_base.dart
// 夸克 / UC 网盘共用实现（两家同为阿里系 XCloud 架构，接口同构）。
//
// 登录：WebView 范式（捕获 kps/sign Cookie）——原原生扫码链路的 st 兑换
// 接口 /1/clouddrive/login 已被官方下线（404），无替代兑换端点；桌面端
// 走内嵌 WebView 登录窗（原生 Cookie 轮询等 __kps/__pus，落地页补签发
// __puus），凭据粘贴框保留兜底。业务经 cloudRemote 桥转发内嵌 Rust
// （src-tauri/src/cloud/quark_uc.rs）；子类只声明品牌常量。

import { asRecord, asString, cloudGet, cookieHeader } from '../cloudHttp';
import { CloudProvider } from '../cloudProvider';
import { rustDirectLink, rustListDir, rustParseShare, rustSearchFiles, rustShareDirectLink, rustTransferShare, rustValidate } from '../cloudRemote';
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

export abstract class QuarkUcBase extends CloudProvider {
  /** API 域（drive-pc.quark.cn / pc-api.uc.cn）。 */
  abstract get apiHost(): string;

  /** Web 域（Referer 用）。 */
  abstract get webHost(): string;

  /** 客户端品牌参数（夸克 pr=ucpro；UC pr=UCBrowser——2026-10-16 起
   * ucpro 通道对 UC 也收紧拒 Web Cookie，UCBrowser 通道仍宽容）。 */
  abstract get pr(): string;

  /** UA 品牌串（quark-cloud-drive / uc-cloud-drive）。 */
  abstract get uaBrand(): string;

  get commonQuery(): string {
    return `pr=${this.pr}&fr=pc&sys=win32&ve=3.23.2`;
  }

  private get _ua(): string {
    return (
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
      `(KHTML, like Gecko) ${this.uaBrand}/2.5.20 Chrome/100.0.4896.160 ` +
      'Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch'
    );
  }

  /** 带凭据的通用请求头（登录态探测用）。 */
  authHeaders(cred: Record<string, string>): Record<string, string> {
    return {
      'User-Agent': this._ua,
      Referer: `https://${this.webHost}/`,
      Cookie: cookieHeader(cred),
    };
  }

  override get rootPath(): string {
    return '0';
  }

  override get loginKind(): CloudLoginKind {
    return CloudLoginKind.WebviewCookie;
  }

  /** Cookie 轮询域（夸克 quark.cn/pan.quark.cn/pl.quark.cn；UC
   * uc.cn/drive.uc.cn/pc.uc.cn/passport.uc.cn），逐域原生读取。 */
  abstract get captureCookieDomains(): string[];

  /** 登录页横向溢出时登录区是否靠右：夸克/UC 营销页登录区都在右侧
   * 视口外（子类声明 true），窗口内滚到最右直接露出登录卡。 */
  get alignLoginRight(): boolean {
    return false;
  }

  override get webviewLoginUrl(): string {
    return `https://${this.webHost}/`;
  }

  /** 窗口登录捕获规则（cookie 型）：原生轮询等 __kps/__pus 齐活（登录
   * 成功才签发，未登录恒缺）→ 驱动落地页补签发 __puus（稳定锚，落地页
   * init 请求 ~2s 后签发）→ 全量 Cookie 交回 completeLogin。 */
  override get captureRule(): CloudCaptureRule {
    return new CloudCaptureRule({
      cookieDomains: this.captureCookieDomains,
      requiredCookies: ['__kps', '__pus'],
      finalCookies: ['__puus'],
      postLoginUrl: `https://${this.webHost}/`,
      scrollToRight: this.alignLoginRight,
    });
  }

  override get directLinkTtl(): number {
    return 2 * 60 * 60 * 1000;
  }

  // ── 登录（WebView 捕获 Cookie；桌面端仅接收云同步凭据）───

  override async completeLogin(captured: CloudCaptureResult): Promise<CloudAccount> {
    return this.buildAccountFromCookies(captured.cookies);
  }

  /** 登录 Cookie → 账号（Core 状态机；需要昵称/用户 id 探测）。 */
  async buildAccountFromCookies(cookies: Record<string, string>): Promise<CloudAccount> {
    return completeLoginViaCore(this.id, { cookies }, () =>
      this._fallbackBuildAccountFromCookies(cookies),
    );
  }

  /** IPC 不可用/测试环境 fallback（非主实现，语义对齐 Mobile 全量版）。 */
  private async _fallbackBuildAccountFromCookies(
    cookies: Record<string, string>,
  ): Promise<CloudAccount> {
    // 2026-10 Web 端凭据更名：__kps / __pus / __puus 任一在即有效。
    const picked = cookies['__kps'] ?? cookies['__pus'] ?? cookies['__puus'];
    if (picked == null || picked === '') {
      throw new CloudException('登录凭据获取失败，请重试');
    }
    const cookieStr = cookieHeader(cookies);
    let accountId = '';
    let nickname = this.displayName;
    let sessionOk = false;
    const desktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const probe = async (url: string, headers: Record<string, string>): Promise<void> => {
      const resp = await cloudGet(url, { headers });
      if (!resp.isOk) return;
      if (resp.body.trimStart().startsWith('{')) {
        const envelope = resp.json;
        const code = envelope['code'];
        const codeOk =
          code == null ||
          code === 0 ||
          code === '0' ||
          (typeof code === 'string' && /^[+-]?\d+$/.test(code.trim()) && Number(code.trim()) === 0) ||
          envelope['success'] === true;
        if (codeOk) sessionOk = true;
      }
      const data = asRecord(resp.json['data']);
      if (!data) return;
      const member = asRecord(data['member']);
      if (member) {
        const rawUid = member['user_id'] ?? data['user_id'];
        if (rawUid != null) {
          const uid = asString(rawUid);
          if (uid !== '') accountId = uid;
        }
        if (member['nickname'] != null) {
          const nick = asString(member['nickname']);
          if (nick !== '') nickname = nick;
        }
      }
      if (data['user_id'] != null) {
        const localUid = asString(data['user_id']);
        if (localUid !== '') accountId = localUid;
      }
      const localNickRaw = data['nick_name'] ?? data['nickname'] ?? data['user_name'];
      if (localNickRaw != null) {
        const localNick = asString(localNickRaw);
        if (localNick !== '') nickname = localNick;
      }
    };
    try {
      await probe(`https://${this.webHost}/1/clouddrive/member`, {
        'User-Agent': desktopUa,
        Referer: `https://${this.webHost}/`,
        Cookie: cookieStr,
      });
    } catch {
      // 防御式探测：单通道失败不阻断其余通道。
    }
    if (nickname === this.displayName) {
      try {
        await probe(
          `https://${this.apiHost}/1/clouddrive/member?${this.commonQuery}` +
            '&fetch_subscribe=true&fetch_identity=true',
          this.authHeaders(cookies),
        );
      } catch {
        // 防御式探测：单通道失败不阻断其余通道。
      }
    }
    if (nickname === this.displayName) {
      try {
        await probe(`https://${this.webHost}/account/info?fr=pc&platform=pc`, {
          'User-Agent': desktopUa,
          Referer: `https://${this.webHost}/`,
          Cookie: cookieStr,
        });
      } catch {
        // 防御式探测：单通道失败不阻断其余通道。
      }
    }
    if (!sessionOk) {
      throw new CloudException('登录会话未完成，请重新登录');
    }
    if (accountId === '') {
      accountId =
        nickname !== this.displayName
          ? `u_${(await md5Hex(nickname)).substring(0, 12)}`
          : (await md5Hex(cookieStr)).substring(0, 12);
    }
    return new CloudAccount({
      provider: this.id,
      accountId,
      nickname,
      cred: cookies,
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
    return rustParseShare(this.id, url, pwd);
  }

  /** 分享免转存直链（夸克/UC 分享页下载接口）。 */
  override async getShareDirectLink(
    cred: Record<string, string> | null,
    share: CloudShareParse,
    file: CloudFile,
  ): Promise<CloudDirectLink> {
    return rustShareDirectLink(this.id, cred, share, file);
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
}
