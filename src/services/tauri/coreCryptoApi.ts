// Core 云盘登录加密纯函数 Tauri 命令封装（RSA/AES/SPKI）。
import { tauriInvoke } from './invoke';

export function rsaPkcs1EncryptHexViaCore(
  plain: string,
  modulusHex: string,
  exponentHex: string,
): Promise<string> {
  return tauriInvoke('rsa_pkcs1_encrypt_hex_core', { plain, modulusHex, exponentHex });
}

export function rsaPkcs1EncryptB64ViaCore(
  plain: string,
  modulusHex: string,
  exponentHex: string,
): Promise<string> {
  return tauriInvoke('rsa_pkcs1_encrypt_b64_core', { plain, modulusHex, exponentHex });
}

export function aesEcbPkcs7EncryptB64ViaCore(plain: string, key: string): Promise<string> {
  return tauriInvoke('aes_ecb_pkcs7_encrypt_b64_core', { plain, key });
}

export function parseSpkiPublicKeyViaCore(
  b64Key: string,
): Promise<{ modulusHex: string; exponentHex: string } | null> {
  return tauriInvoke('parse_spki_public_key_core', { b64Key });
}

export function md5HexViaCore(input: string): Promise<string> {
  return tauriInvoke('md5_hex_core', { input });
}

export function sha1HexViaCore(input: string): Promise<string> {
  return tauriInvoke('sha1_hex_core', { input });
}

export function uuidV4ViaCore(): Promise<string> {
  return tauriInvoke('uuid_v4_core', {});
}
