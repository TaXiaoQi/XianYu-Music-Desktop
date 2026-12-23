//! Core 云盘登录加密纯函数的 Tauri 命令桥（RSA/AES/SPKI）。
use serde::Serialize;
use xianyu_core::cloud::auth_crypto;

#[derive(Serialize)]
pub struct SpkiPublicKeyContract {
    pub modulus_hex: String,
    pub exponent_hex: String,
}

#[tauri::command]
pub fn rsa_pkcs1_encrypt_hex_core(
    plain: String,
    modulus_hex: String,
    exponent_hex: String,
) -> Result<String, String> {
    auth_crypto::rsa_pkcs1_encrypt_hex(&plain, &modulus_hex, &exponent_hex).map_err(String::from)
}

#[tauri::command]
pub fn rsa_pkcs1_encrypt_b64_core(
    plain: String,
    modulus_hex: String,
    exponent_hex: String,
) -> Result<String, String> {
    auth_crypto::rsa_pkcs1_encrypt_b64(&plain, &modulus_hex, &exponent_hex).map_err(String::from)
}

#[tauri::command]
pub fn aes_ecb_pkcs7_encrypt_b64_core(plain: String, key: String) -> Result<String, String> {
    auth_crypto::aes_ecb_pkcs7_encrypt_b64(&plain, &key).map_err(String::from)
}

#[tauri::command]
pub fn parse_spki_public_key_core(b64_key: String) -> Option<SpkiPublicKeyContract> {
    auth_crypto::parse_spki_public_key(&b64_key).map(|(n, e)| SpkiPublicKeyContract {
        modulus_hex: n,
        exponent_hex: e,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_and_rsa_bridge_roundtrip() {
        let aes = aes_ecb_pkcs7_encrypt_b64_core("hello".into(), "0123456789abcdef".into())
            .expect("aes ok");
        assert!(!aes.is_empty());
        let b64 = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCZLyV4gHNDUGJMZoOcYauxmNEsKrc0TlLeBEVVIIQNzG4WqjimceOj5R9ETwDeeSN3yejAKLGHgx83lyy2wBjvnbfm/nLObyWwQD/09CmpZdxoFYCH6rdDjRpwZOZ2nXSZpgkZXoOBkfNXNxnN74aXtho2dqBynTw3NFTWyQl8BQIDAQAB";
        let key = parse_spki_public_key_core(b64.into()).expect("spki ok");
        assert!(!key.modulus_hex.is_empty());
        let out = rsa_pkcs1_encrypt_hex_core("16608240512".into(), key.modulus_hex, "010001".into())
            .expect("rsa ok");
        assert_eq!(out.len(), 256);
    }
}
