//! 控制通道应用层加密原语（v4：X25519 临时密钥交换 + AES-256-CTR + HMAC-SHA256）。
//!
//! 与移动端 `lib/src/desktop_link/desktop_link_crypto.dart` 逐字节对齐：
//! - 握手：配对码走「X25519 共享密钥 + 迭代 HMAC-SHA256 KDF」，token 走 256-bit
//!   共享密钥 HMAC 证明；握手帧仅含 nonce / 临时公钥 / HMAC 证明；
//! - 会话密钥：`master = HMAC(长期密钥或配对基础密钥, transcript)` → 派生
//!   方向独立的 `c2s` / `s2c` 帧加密器；临时私钥握手结束即丢弃（前向保密）；
//! - 帧载荷：加密后包成 `{"e":"base64(iv16||ciphertext||hmac32)"}`，
//!   明文前缀 8 字节大端发送计数器，接收端严格校验连续性以拒绝重放/乱序。

use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
use aes::Aes256;
use base64::{engine::general_purpose, Engine as _};
use hmac::{Hmac, Mac};
use ring::agreement;
use sha2::Sha256;

pub const ENC_ALGO: &str = "x25519-aes256ctr-hmac-sha256";
/// 配对码派生基础密钥的迭代 HMAC 次数。
pub const KDF_ITERATIONS: u32 = 20_000;
const LABEL: &str = "xy-control-v4";

type HmacSha256 = Hmac<Sha256>;

pub fn random_bytes(len: usize) -> Result<Vec<u8>, String> {
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|e| format!("随机数生成失败: {e}"))?;
    Ok(buf)
}

pub fn random_hex(len: usize) -> Result<String, String> {
    Ok(hex::encode(random_bytes(len)?))
}

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(key).expect("HMAC 接受任意长度密钥");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

pub fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    hex::encode(hmac_sha256(key, data))
}

pub fn constant_time_eq_bytes(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

pub fn constant_time_eq_str(left: &str, right: &str) -> bool {
    constant_time_eq_bytes(left.as_bytes(), right.as_bytes())
}

// ==================== X25519 临时密钥交换（ring） ====================

/// 一次握手的 X25519 临时密钥（私钥仅存内存，握手后随状态丢弃）。
pub struct EphemeralKey {
    private: agreement::EphemeralPrivateKey,
    pub public_key: Vec<u8>,
}

impl EphemeralKey {
    pub fn generate() -> Result<Self, String> {
        let rng = ring::rand::SystemRandom::new();
        let private = agreement::EphemeralPrivateKey::generate(&agreement::X25519, &rng)
            .map_err(|_| "生成 X25519 临时密钥失败".to_string())?;
        let public_key = private
            .compute_public_key()
            .map_err(|_| "计算 X25519 公钥失败".to_string())?
            .as_ref()
            .to_vec();
        Ok(Self {
            private,
            public_key,
        })
    }

    /// 与对端 32 字节公钥协商共享密钥；全零/非法公钥由 ring 拒绝。
    pub fn agree(self, peer_public_key: &[u8]) -> Result<Vec<u8>, String> {
        if peer_public_key.len() != 32 {
            return Err("X25519 公钥长度非法".to_string());
        }
        let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, peer_public_key);
        agreement::agree_ephemeral(self.private, &peer, |secret| secret.to_vec())
            .map_err(|_| "X25519 密钥协商失败".to_string())
    }
}

pub fn encode_eph(public_key: &[u8]) -> String {
    general_purpose::STANDARD.encode(public_key)
}

pub fn decode_eph(encoded: &str) -> Option<Vec<u8>> {
    let bytes = general_purpose::STANDARD.decode(encoded.trim()).ok()?;
    (bytes.len() == 32).then_some(bytes)
}

// ==================== 凭据证明与密钥派生 ====================

/// 已配对 token 为 64 位 hex（32 字节熵），解密为原始密钥字节。
pub fn token_key_bytes(token_hex: &str) -> Option<Vec<u8>> {
    let bytes = hex::decode(token_hex).ok()?;
    (bytes.len() == 32).then_some(bytes)
}

/// 客户端 token 证明：HMAC(token, "…|token|C|device_name|pubC")。
pub fn token_client_proof(
    token_hex: &str,
    client_nonce: &str,
    device_name: &str,
    client_eph_b64: &str,
) -> Option<String> {
    let key = token_key_bytes(token_hex)?;
    Some(hmac_sha256_hex(
        &key,
        format!("{LABEL}|token|{client_nonce}|{device_name}|{client_eph_b64}").as_bytes(),
    ))
}

/// 服务端 token 接受证明：HMAC(token, "…|accept|C|S|pubC|pubS")。
pub fn token_server_proof(
    token_hex: &str,
    client_nonce: &str,
    server_nonce: &str,
    client_eph_b64: &str,
    server_eph_b64: &str,
) -> Option<String> {
    let key = token_key_bytes(token_hex)?;
    Some(hmac_sha256_hex(
        &key,
        format!("{LABEL}|accept|{client_nonce}|{server_nonce}|{client_eph_b64}|{server_eph_b64}")
            .as_bytes(),
    ))
}

/// token 模式会话主密钥：绑定两端 nonce 与 X25519 共享密钥。
pub fn token_master_key(
    token_hex: &str,
    client_nonce: &str,
    server_nonce: &str,
    shared_secret_hex: &str,
) -> Option<Vec<u8>> {
    let key = token_key_bytes(token_hex)?;
    Some(hmac_sha256(
        &key,
        format!("{LABEL}|master|{client_nonce}|{server_nonce}|{shared_secret_hex}").as_bytes(),
    ))
}

/// 迭代 HMAC-SHA256 KDF：k0 = HMAC(secret, salt)，k_i = HMAC(secret, k_{i-1})。
pub fn iterated_hmac_kdf(secret: &[u8], salt: &[u8], iterations: u32) -> Vec<u8> {
    let mut block = hmac_sha256(secret, salt);
    for _ in 1..iterations.max(1) {
        block = hmac_sha256(secret, &block);
    }
    block
}

/// 配对码基础密钥：以两端 nonce、临时公钥与 X25519 共享密钥为盐拉伸配对码。
pub fn pair_base_key(
    code: &str,
    client_nonce: &str,
    server_nonce: &str,
    client_eph_b64: &str,
    server_eph_b64: &str,
    shared_secret_hex: &str,
) -> Vec<u8> {
    let salt = format!(
        "{LABEL}|pair|{client_nonce}|{server_nonce}|{client_eph_b64}|{server_eph_b64}|{shared_secret_hex}"
    );
    iterated_hmac_kdf(code.as_bytes(), salt.as_bytes(), KDF_ITERATIONS)
}

/// 配对码归一化：忽略分隔符并转大写（配对码为无歧义大写字母数字）。
pub fn normalize_pairing_code(raw: &str) -> String {
    raw.chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| ch.to_ascii_uppercase())
        .collect()
}

/// 客户端配对证明：HMAC(pair_base_key, "…|pair|C|S|pubC|pubS")。
pub fn pair_client_proof(
    base_key: &[u8],
    client_nonce: &str,
    server_nonce: &str,
    client_eph_b64: &str,
    server_eph_b64: &str,
) -> String {
    hmac_sha256_hex(
        base_key,
        format!("{LABEL}|pair|{client_nonce}|{server_nonce}|{client_eph_b64}|{server_eph_b64}")
            .as_bytes(),
    )
}

/// 服务端配对接受证明：HMAC(pair_base_key, "…|pair-accept|C|S|pubC|pubS")。
pub fn pair_server_proof(
    base_key: &[u8],
    client_nonce: &str,
    server_nonce: &str,
    client_eph_b64: &str,
    server_eph_b64: &str,
) -> String {
    hmac_sha256_hex(
        base_key,
        format!(
            "{LABEL}|pair-accept|{client_nonce}|{server_nonce}|{client_eph_b64}|{server_eph_b64}"
        )
        .as_bytes(),
    )
}

/// 配对模式会话主密钥 = 配对基础密钥（已绑定 X25519 共享密钥与 nonce）。
pub fn pair_master_key(base_key: &[u8]) -> Vec<u8> {
    hmac_sha256(base_key, format!("{LABEL}|master").as_bytes())
}

/// 会话方向信息串（与 Dart 端保持一致）。
pub fn c2s_info(client_nonce: &str, server_nonce: &str) -> String {
    format!("{LABEL}|c2s|{client_nonce}|{server_nonce}")
}

pub fn s2c_info(client_nonce: &str, server_nonce: &str) -> String {
    format!("{LABEL}|s2c|{client_nonce}|{server_nonce}")
}

// ==================== AES-256-CTR ====================

/// AES-256-CTR：累加器为 16 字节大端计数器（初值 = iv），逐块加密生成密钥流。
pub fn aes256_ctr(key: &[u8], iv: &[u8], data: &[u8]) -> Vec<u8> {
    assert_eq!(key.len(), 32, "AES-256 需要 32 字节密钥");
    assert_eq!(iv.len(), 16, "CTR 需要 16 字节初始计数器");
    let cipher = Aes256::new(GenericArray::from_slice(key));
    let mut counter = [0u8; 16];
    counter.copy_from_slice(iv);
    let mut out = Vec::with_capacity(data.len());
    for chunk in data.chunks(16) {
        let mut keystream = GenericArray::clone_from_slice(&counter);
        cipher.encrypt_block(&mut keystream);
        for (idx, byte) in chunk.iter().enumerate() {
            out.push(byte ^ keystream[idx]);
        }
        for pos in (0..16).rev() {
            counter[pos] = counter[pos].wrapping_add(1);
            if counter[pos] != 0 {
                break;
            }
        }
    }
    out
}

// ==================== 帧加密器 ====================

/// 单方向帧加密器：独立加密密钥、MAC 密钥与发送/接收防重放计数器。
#[derive(Clone)]
pub struct FrameCipher {
    enc_key: Vec<u8>,
    mac_key: Vec<u8>,
    send_counter: u64,
    recv_counter: u64,
}

impl FrameCipher {
    /// 由 master key 与方向信息派生：`sub = HMAC(master, info)`，
    /// `enc = HMAC(sub, "enc")`，`mac = HMAC(sub, "mac")`。
    pub fn derive(master_key: &[u8], info: &str) -> Self {
        let sub = hmac_sha256(master_key, info.as_bytes());
        Self::from_keys(hmac_sha256(&sub, b"enc"), hmac_sha256(&sub, b"mac"))
    }

    pub fn from_keys(enc_key: Vec<u8>, mac_key: Vec<u8>) -> Self {
        Self {
            enc_key,
            mac_key,
            send_counter: 0,
            recv_counter: 0,
        }
    }

    /// 用指定 IV 封包（使用当前发送计数器，确定性，供跨语言向量测试）。
    pub fn seal_with_iv(&mut self, msg_type: u8, payload_json: &str, iv: &[u8; 16]) -> String {
        let counter = self.send_counter;
        self.send_counter = self.send_counter.wrapping_add(1);
        let mut plaintext = Vec::with_capacity(8 + payload_json.len());
        plaintext.extend_from_slice(&counter.to_be_bytes());
        plaintext.extend_from_slice(payload_json.as_bytes());
        let ciphertext = aes256_ctr(&self.enc_key, iv, &plaintext);
        let mut mac_input = Vec::with_capacity(1 + 16 + ciphertext.len());
        mac_input.push(msg_type);
        mac_input.extend_from_slice(iv);
        mac_input.extend_from_slice(&ciphertext);
        let tag = hmac_sha256(&self.mac_key, &mac_input);
        let mut blob = Vec::with_capacity(16 + ciphertext.len() + 32);
        blob.extend_from_slice(iv);
        blob.extend_from_slice(&ciphertext);
        blob.extend_from_slice(&tag);
        serde_json::json!({ "e": general_purpose::STANDARD.encode(blob) }).to_string()
    }

    /// 随机 IV 封包，返回 `{"e":"<base64>"}` 文本。
    pub fn seal(&mut self, msg_type: u8, payload_json: &str) -> Result<String, String> {
        let iv_bytes = random_bytes(16)?;
        let mut iv = [0u8; 16];
        iv.copy_from_slice(&iv_bytes);
        Ok(self.seal_with_iv(msg_type, payload_json, &iv))
    }

    /// 解包并校验 MAC 与递增计数器；任何格式错误/校验失败/重放返回 None。
    pub fn open(&mut self, msg_type: u8, envelope_json: &str) -> Option<String> {
        let parsed: serde_json::Value = serde_json::from_str(envelope_json).ok()?;
        let encoded = parsed.get("e")?.as_str()?;
        let blob = general_purpose::STANDARD.decode(encoded).ok()?;
        if blob.len() < 16 + 8 + 32 {
            return None;
        }
        let (iv, rest) = blob.split_at(16);
        let (ciphertext, tag) = rest.split_at(rest.len() - 32);
        let mut mac_input = Vec::with_capacity(1 + 16 + ciphertext.len());
        mac_input.push(msg_type);
        mac_input.extend_from_slice(iv);
        mac_input.extend_from_slice(ciphertext);
        let expected = hmac_sha256(&self.mac_key, &mac_input);
        if !constant_time_eq_bytes(&expected, tag) {
            return None;
        }
        let plaintext = aes256_ctr(&self.enc_key, iv, ciphertext);
        if plaintext.len() < 8 {
            return None;
        }
        // 8 字节大端计数器必须严格等于期望值：重放/乱序/丢帧一律丢弃
        let mut counter_bytes = [0u8; 8];
        counter_bytes.copy_from_slice(&plaintext[..8]);
        if u64::from_be_bytes(counter_bytes) != self.recv_counter {
            return None;
        }
        self.recv_counter = self.recv_counter.wrapping_add(1);
        String::from_utf8(plaintext[8..].to_vec()).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ctr_matches_known_aes256_vector() {
        let key = [0u8; 32];
        let iv = [0u8; 16];
        let plaintext = [0u8; 16];
        let out = aes256_ctr(&key, &iv, &plaintext);
        let expect = hex::decode("dc95c078a2408989ad48a21492842087").unwrap();
        assert_eq!(out, expect);
    }

    #[test]
    fn x25519_ephemeral_agreement_is_symmetric_and_rejects_bad_keys() {
        let alice = EphemeralKey::generate().unwrap();
        let bob = EphemeralKey::generate().unwrap();
        let alice_pub = alice.public_key.clone();
        let bob_pub = bob.public_key.clone();
        assert_eq!(alice_pub.len(), 32);
        let s1 = alice.agree(&bob_pub).unwrap();
        let s2 = bob.agree(&alice_pub).unwrap();
        assert_eq!(s1.len(), 32);
        assert_eq!(s1, s2);
        // 全零公钥（低阶点）与非法长度必须被拒绝
        let low_order = [0u8; 32];
        let c = EphemeralKey::generate().unwrap();
        assert!(c.agree(&low_order).is_err());
        let d = EphemeralKey::generate().unwrap();
        assert!(d.agree(&[1u8; 16]).is_err());
    }

    #[test]
    fn seal_open_roundtrip_replay_and_tamper_detection() {
        let master = [7u8; 32];
        let mut cipher = FrameCipher::derive(&master, "xy-control-v4|c2s|aa|bb");
        let payload = r#"{"action":"seek","arg":{"pos":30.5}}"#;
        let sealed = cipher.seal(0x20, payload).unwrap();
        assert!(sealed.starts_with(r#"{"e":"#));
        assert_eq!(cipher.open(0x20, &sealed).as_deref(), Some(payload));
        // 重放同一帧必须被拒绝
        assert!(cipher.open(0x20, &sealed).is_none());
        // 下一帧可正常通过
        let sealed2 = cipher.seal(0x20, r#"{"action":"next"}"#).unwrap();
        assert_eq!(cipher.open(0x20, &sealed2).as_deref(), Some(r#"{"action":"next"}"#));
        // 篡改 msg_type 或密文必须验签失败
        let mut peer = FrameCipher::derive(&master, "xy-control-v4|c2s|aa|bb");
        let sealed3 = peer.seal(0x20, payload).unwrap();
        assert!(cipher.open(0x21, &sealed3).is_none());
        let tampered = sealed3.replacen("\"e\":\"", "\"e\":\"A", 1);
        assert!(peer.open(0x20, &tampered).is_none());
    }

    #[test]
    fn deterministic_seal_vector_is_stable() {
        // 与 Dart 端 link_crypto 交叉验证的固定向量（key=00..1f, iv=00..0f, 计数器 0）
        let enc: Vec<u8> = (0u8..32).collect();
        let mac: Vec<u8> = (32u8..64).collect();
        let iv: Vec<u8> = (0u8..16).collect();
        let mut iv_arr = [0u8; 16];
        iv_arr.copy_from_slice(&iv);
        let mut cipher = FrameCipher::from_keys(enc, mac);
        let sealed = cipher.seal_with_iv(0x20, r#"{"a":1}"#, &iv_arr);
        assert_eq!(
            sealed,
            r#"{"e":"AAECAwQFBgcICQoLDA0OD1puBFcI+3GWiww0Hzjy29DH3QZH+ueCvog0st8DsgpToIZ5X+BH1CR9TyX0laHX"}"#
        );
        let master: Vec<u8> = (0u8..32).collect();
        let derived = FrameCipher::derive(&master, "probe");
        assert_eq!(
            hex::encode(&derived.enc_key),
            "a80c5caab0fdeca0dc63d196f4a48966f8ff4574e95420eb31e811daf0f64827"
        );
        assert_eq!(
            hex::encode(&derived.mac_key),
            "2cbc82a9d2685eb50b8ffa2623a1fbf18d1b7163aacaff5705b4cec84582c3a8"
        );
    }

    #[test]
    fn handshake_proof_vectors_match_dart() {
        let token = "ab".repeat(32);
        let shared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";
        let pub_c = "cHViQw==";
        let pub_s = "cHViUw==";
        assert_eq!(
            token_client_proof(&token, "cnonce", "手机", pub_c).unwrap(),
            "f0a77c6477a4a9b3e4543d9a1bebcaec8059d3ddf0ee4672c2a744c3c9203fbb"
        );
        assert_eq!(
            token_server_proof(&token, "cnonce", "sn", pub_c, pub_s).unwrap(),
            "189c27dc573e2b49ed6900a21e149d4b5506b2af865345714362a0ff23998aa1"
        );
        assert_eq!(
            hex::encode(token_master_key(&token, "cnonce", "sn", shared).unwrap()),
            "13bbb3e8a3d2ec9bdeb68cc46193866c15dc5649d179e68fa48fedc09a6a38e3"
        );
        let base = pair_base_key("123456", "cnonce", "sn", pub_c, pub_s, shared);
        assert_eq!(
            hex::encode(&base),
            "1e07392e7cf24f17e12144ae37d428dcf830300e2bc610330a5e1ccbba0c3f80"
        );
        assert_eq!(
            pair_client_proof(&base, "cnonce", "sn", pub_c, pub_s),
            "098fef6e8da5e3eb29a522d24f332e9161ef88d95aa89cfc4e1973d5e3722cfd"
        );
        assert_eq!(
            pair_server_proof(&base, "cnonce", "sn", pub_c, pub_s),
            "6b2107242298ea4e96a1d3f2b1501cf3e311bfdca360f0b7abf0aebadabdd690"
        );
        assert_eq!(
            hex::encode(pair_master_key(&base)),
            "adb174a5eca97d6b5bd608ce6b3ec9cac42bb3112d25707b334cea767feb3204"
        );
    }

    #[test]
    fn constant_time_and_pairing_code_normalization() {
        let token = "a".repeat(64);
        let proof = token_client_proof(&token, "cnonce", "手机", "cHViQw==").unwrap();
        assert_eq!(proof.len(), 64);
        assert!(constant_time_eq_str(&proof, &proof));
        assert!(!constant_time_eq_str("abc", "abd"));
        assert!(token_key_bytes("zz").is_none());
        assert_eq!(normalize_pairing_code(" ab-cd ef12 "), "ABCDEF12");
    }
}
