// 移植自移动端 lib/src/cloud/providers/http_login_support.dart
// HTTP 账密登录支撑：登录限频 + 失败指数退避（风控），以及各盘通用
// 加密小工具（md5 / uuid / 天翼 RSA-PKCS1）。
//
// 使用约定：loginWithFields 实现入口先 `gate.ensureAllowed(id)`，请求
// 前后 `recordAttempt` / `recordSuccess|recordFailure`。

import { CloudException } from '../cloudTypes';
import { rsaEncryptB64, rsaEncryptHex } from '../rsa';
import {
  aesEcbPkcs7EncryptB64ViaCore,
  parseSpkiPublicKeyViaCore,
  rsaPkcs1EncryptB64ViaCore,
  md5HexViaCore,
  rsaPkcs1EncryptHexViaCore,
  sha1HexViaCore,
  uuidV4ViaCore,
} from '../../tauri/coreCryptoApi';

type CryptoJsModule = typeof import('crypto-js');

let cryptoJsPromise: Promise<CryptoJsModule> | null = null;

function loadCryptoJs(): Promise<CryptoJsModule> {
  if (!cryptoJsPromise) {
    cryptoJsPromise = import('crypto-js').then((mod) => {
      const maybe = mod as { default?: CryptoJsModule };
      return (maybe.default ?? mod) as CryptoJsModule;
    });
  }
  return cryptoJsPromise;
}

/** 同盘两次登录尝试最小间隔（毫秒）。 */
const MIN_INTERVAL_MS = 30 * 1000;

/** 失败退避上限（毫秒）。 */
const MAX_BACKOFF_MS = 10 * 60 * 1000;

export class HttpLoginGate {
  private static _instance: HttpLoginGate | null = null;

  static get instance(): HttpLoginGate {
    if (!HttpLoginGate._instance) {
      HttpLoginGate._instance = new HttpLoginGate();
    }
    return HttpLoginGate._instance;
  }

  private _lastAttempt = new Map<string, number>();
  private _failCount = new Map<string, number>();

  private constructor() {}

  /** 登录尝试前调用；处于限频/退避期直接抛 CloudException。 */
  ensureAllowed(providerId: string): void {
    const last = this._lastAttempt.get(providerId);
    if (last == null) return;
    const waitMs = this._waitDuration(providerId, last);
    if (waitMs > 0) {
      throw new CloudException(`操作过于频繁，请 ${Math.floor(waitMs / 1000) + 1} 秒后再试`);
    }
  }

  recordAttempt(providerId: string): void {
    this._lastAttempt.set(providerId, Date.now());
  }

  recordFailure(providerId: string): void {
    this._failCount.set(providerId, (this._failCount.get(providerId) ?? 0) + 1);
  }

  recordSuccess(providerId: string): void {
    this._failCount.delete(providerId);
    this._lastAttempt.delete(providerId);
  }

  private _waitDuration(providerId: string, last: number): number {
    const fails = this._failCount.get(providerId) ?? 0;
    // 首次失败不退避（手滑输错只等最小间隔）；从第二次失败开始翻倍，封顶 10 分钟
    const shift = fails <= 1 ? 0 : Math.min(fails - 1, 4);
    let backoff = MIN_INTERVAL_MS * (1 << shift);
    if (backoff > MAX_BACKOFF_MS) backoff = MAX_BACKOFF_MS;
    const remain = backoff - (Date.now() - last);
    return remain > 0 ? remain : 0;
  }
}

/** MD5 hex（UTF-8 输入），与 Dart md5.convert(utf8.encode(input)) 语义一致。 */
export async function md5Hex(input: string): Promise<string> {
  try {
    return await md5HexViaCore(input);
  } catch { /* Core 不可用 → CryptoJS fallback */ }
  const CryptoJS = await loadCryptoJs();
  return CryptoJS.MD5(input).toString();
}

/** SHA1 hex 小写（139 服务密码通道 dycPwd 再转大写）。 */
export async function sha1Hex(input: string): Promise<string> {
  try {
    return await sha1HexViaCore(input);
  } catch { /* Core 不可用 → CryptoJS fallback */ }
  const CryptoJS = await loadCryptoJs();
  return CryptoJS.SHA1(input).toString();
}

/** AES-128-ECB PKCS#7 加密（base64 输出。139 encryptMsg 用，对齐移动端
 * aesEcbPkcs7B64）。密钥按 UTF-8 字节取用（16 位字母数字 = 128 位）。 */
export async function aesEcbPkcs7B64(plain: string, key: string): Promise<string> {
  try {
    return await aesEcbPkcs7EncryptB64ViaCore(plain, key);
  } catch { /* Core 不可用（测试/旧版本）→ CryptoJS fallback */ }
  const CryptoJS = await loadCryptoJs();
  return CryptoJS.AES.encrypt(
    CryptoJS.enc.Utf8.parse(plain),
    CryptoJS.enc.Utf8.parse(key),
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 },
  ).toString();
}

/** 随机 UUID v4（小写，带连字符）。多盘设备指纹/请求 id 用。 */
export async function uuidV4(): Promise<string> {
  try {
    return await uuidV4ViaCore();
  } catch { /* Core 不可用 → WebCrypto fallback */ }
  const hex = (n: number): string => {
    const buf = new Uint8Array(Math.ceil(n / 2));
    crypto.getRandomValues(buf);
    return Array.from(buf)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, n);
  };
  const variantBuf = new Uint8Array(1);
  crypto.getRandomValues(variantBuf);
  const variant = '89ab'[variantBuf[0] & 3];
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
}

/** 天翼 logbox RSA 公钥加密（PKCS#1 v1.5，hex 输出）。 */
export async function rsaPkcs1Hex(plain: string, modulusHex: string, exponentHex: string): Promise<string> {
  try {
    return await rsaPkcs1EncryptHexViaCore(plain, modulusHex, exponentHex);
  } catch { /* Core 不可用 → 本地 BigInt fallback */ }
  return rsaEncryptHex(modulusHex, exponentHex, plain);
}

/** RSA 公钥加密（PKCS#1 v1.5，base64 输出。139 mcloud-skey 用）。 */
export async function rsaPkcs1B64(plain: string, modulusHex: string, exponentHex: string): Promise<string> {
  try {
    return await rsaPkcs1EncryptB64ViaCore(plain, modulusHex, exponentHex);
  } catch { /* Core 不可用 → 本地 BigInt fallback */ }
  return rsaEncryptB64(modulusHex, exponentHex, plain);
}

export async function parseSpki(b64Key: string): Promise<[string, string]> {
  try {
    const key = await parseSpkiPublicKeyViaCore(b64Key);
    if (key) return [key.modulusHex, key.exponentHex];
  } catch { /* Core 不可用 → 本地 ASN.1 fallback */ }
  return parseSpkiLocal(b64Key);
}

function parseSpkiLocal(b64Key: string): [string, string] {
  const d = Uint8Array.from(atob(b64Key), (c) => c.charCodeAt(0));
  let pos = 0;
  const item = (): [number, number, number] => {
    const tag = d[pos++]!;
    let len = d[pos++]!;
    if (len & 0x80) {
      const nb = len & 0x7f;
      len = 0;
      for (let i = 0; i < nb; i++) len = (len << 8) | d[pos + i]!;
      pos += nb;
    }
    const start = pos;
    pos += len;
    return [tag, start, pos];
  };
  const top = item(); // 外层 SEQUENCE
  pos = top[1]!; // 子项从外层内容起点重新定位
  item(); // AlgorithmIdentifier
  const [, bitStart] = item(); // BIT STRING
  // BIT STRING 内容首字节是未用位数（RSA 恒为 0），跳过。
  pos = bitStart + 1;
  const [, rsaStart] = item(); // 内层 SEQUENCE（rsaPublicKey）
  pos = rsaStart;
  const [, nStart, nEnd] = item();
  const [, eStart, eEnd] = item();
  const hexOf = (s: number, e: number): string =>
    Array.from(d.slice(s, e))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  return [hexOf(nStart, nEnd), hexOf(eStart, eEnd)];
}
