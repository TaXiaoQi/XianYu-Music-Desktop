// 网盘播放上下文（从 features/playback/cloudPlaybackResolver.ts 下沉到 services/cloud，
// 供 library 等下层/同层模块复用，消除 feature → feature 交叉依赖）。
import type { Song } from '../../types';
import { CloudFile, CloudShareParse } from './cloudTypes';

export class CloudPlayContext {
  readonly provider: string;

  /** 绑定账号 id；分享免登录直链（无需凭据的盘）传 '_'。 */
  readonly accountId: string;

  readonly file: CloudFile;

  /** 分享上下文：免转存直链（directPlayable）播放时携带。 */
  readonly share: CloudShareParse | null;

  constructor(init: {
    provider: string;
    accountId: string;
    file: CloudFile;
    share?: CloudShareParse | null;
  }) {
    this.provider = init.provider;
    this.accountId = init.accountId;
    this.file = init.file;
    this.share = init.share ?? null;
  }

  /** 播放标识：`cloud://<provider>/<accountId>/<urlEncodedFileJson>`。 */
  get path(): string {
    return `cloud://${this.provider}/${this.accountId}/${encodeURIComponent(JSON.stringify(this.file.toJson()))}`;
  }

  toJson(): Record<string, unknown> {
    const out: Record<string, unknown> = {
      provider: this.provider,
      accountId: this.accountId,
      file: this.file.toJson(),
    };
    if (this.share) {
      out['share'] = {
        providerId: this.share.providerId,
        shareId: this.share.shareId,
        shareToken: this.share.shareToken,
        passcode: this.share.passcode,
        directPlayable: this.share.directPlayable,
        files: this.share.files.map((f) => f.toJson()),
      };
    }
    return out;
  }

  static tryParse(raw: unknown): CloudPlayContext | null {
    if (typeof raw !== 'string' || !raw) return null;
    try {
      const j: unknown = JSON.parse(raw);
      if (typeof j !== 'object' || j === null || Array.isArray(j)) return null;
      const rec = j as Record<string, unknown>;
      const shareRec =
        typeof rec['share'] === 'object' && rec['share'] !== null
          ? (rec['share'] as Record<string, unknown>)
          : null;
      return new CloudPlayContext({
        provider: String(rec['provider'] ?? ''),
        accountId: String(rec['accountId'] ?? ''),
        file: CloudFile.fromJson(rec['file'] ?? {}),
        share: shareRec
          ? new CloudShareParse({
              providerId: String(shareRec['providerId'] ?? ''),
              shareId: shareRec['shareId'] != null ? String(shareRec['shareId']) : null,
              shareToken: shareRec['shareToken'] != null ? String(shareRec['shareToken']) : null,
              passcode: shareRec['passcode'] != null ? String(shareRec['passcode']) : null,
              directPlayable: shareRec['directPlayable'] === true,
              files: Array.isArray(shareRec['files'])
                ? (shareRec['files'] as unknown[]).map((f) => CloudFile.fromJson(f))
                : [],
            })
          : null,
      });
    } catch (e) {
      console.warn('[cloud] 网盘播放上下文解析失败:', e);
      return null;
    }
  }

  /** 从 cloud:// path 反解（rawData 丢失时的兜底；无分享上下文）。 */
  static tryParsePath(path: string): CloudPlayContext | null {
    if (!path.startsWith('cloud://')) return null;
    const rest = path.slice('cloud://'.length);
    const p1 = rest.indexOf('/');
    if (p1 <= 0) return null;
    const rest2 = rest.slice(p1 + 1);
    const p2 = rest2.indexOf('/');
    if (p2 < 0) return null;
    try {
      const file = CloudFile.fromJson(
        JSON.parse(decodeURIComponent(rest2.slice(p2 + 1))),
      );
      return new CloudPlayContext({
        provider: rest.slice(0, p1),
        accountId: rest2.slice(0, p2),
        file,
      });
    } catch (e) {
      console.warn('[cloud] 网盘播放路径反解失败:', e);
      return null;
    }
  }
}

/** 网盘文件构造可播放 Song（时长由播放器实测回填）。 */
export const cloudSongFromContext = (
  ctx: CloudPlayContext,
  artistName: string,
): Song => ({
  name: ctx.file.name,
  title: ctx.file.name,
  path: ctx.path,
  artist: artistName,
  artist_names: [artistName],
  effective_artist_names: [artistName],
  album: '',
  album_artist: '',
  album_key: '',
  is_various_artists_album: false,
  collapse_artist_credits: false,
  duration: 0,
  rawData: { cloud: JSON.stringify(ctx.toJson()) },
});
