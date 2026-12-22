// 配对与鉴权（控制通道 v3 加密握手）：
// - 首配：6 位配对码 + 两端随机 nonce 经迭代 HMAC-SHA256 派生基础密钥，
//   客户端提交配对证明后一次性作废配对码并签发 256-bit token；
// - 重连：客户端用 token 计算 HMAC 证明，服务端据此识别设备并回发接受证明；
// - 状态持久化在 app_config_dir/control_channel.json（token 优先系统 keyring）；
//   配对码仅存内存。

use super::crypto::{
    constant_time_eq_str, normalize_pairing_code, pair_base_key, pair_client_proof,
    token_client_proof,
};
use super::server::HelloAuth;
use getrandom::fill;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 已配对设备上限，超出挤掉最旧。
const MAX_DEVICES: usize = 3;
/// 配对码有效期。
const CODE_TTL: Duration = Duration::from_secs(30 * 60);
/// 连续鉴权失败达到上限后触发的锁定时长（防 6 位配对码被暴力枚举）。
const MAX_FAILED_ATTEMPTS: u32 = 8;
const LOCKOUT_DURATION: Duration = Duration::from_secs(60);
/// 已配对 token 优先存系统凭据库（keyring），失败时才回退到配置文件。
#[cfg(not(test))]
const KEYRING_SERVICE: &str = "xianyu-music-control-channel";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TokenEntry {
    pub token: String,
    pub device_name: String,
    /// unix 秒
    pub paired_at: u64,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct PersistedConfig {
    /// 允许遥控总开关（默认开）
    #[serde(default = "default_true")]
    enabled: bool,
    /// SSDP 通告 USN（首次生成后固定）
    #[serde(default)]
    udn: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tokens: Vec<TokenEntry>,
}

impl Default for PersistedConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            udn: String::new(),
            tokens: Vec::new(),
        }
    }
}

fn default_true() -> bool {
    true
}

struct Inner {
    enabled: bool,
    udn: String,
    tokens: Vec<TokenEntry>,
    pairing_code: String,
    code_expires_at: Option<Instant>,
    failed_attempts: u32,
    locked_until: Option<Instant>,
}

impl Inner {
    /// 总开关关闭或处于失败锁定期时拒绝全部鉴权；顺带清理已到期的锁定。
    fn auth_blocked(&mut self) -> bool {
        if !self.enabled {
            return true;
        }
        if let Some(until) = self.locked_until {
            if until > Instant::now() {
                return true;
            }
            self.locked_until = None;
        }
        false
    }

    fn note_failure(&mut self) {
        self.failed_attempts = self.failed_attempts.saturating_add(1);
        if self.failed_attempts >= MAX_FAILED_ATTEMPTS {
            self.failed_attempts = 0;
            self.locked_until = Some(Instant::now() + LOCKOUT_DURATION);
        }
    }
}

pub struct PairingManager {
    path: PathBuf,
    inner: Mutex<Inner>,
}

#[cfg(test)]
fn keyring_entry(_config_path: &Path) -> Option<keyring::Entry> {
    // 测试不触碰真实系统凭据库，走文件回退保证隔离。
    None
}

#[cfg(not(test))]
fn keyring_entry(config_path: &Path) -> Option<keyring::Entry> {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    config_path.hash(&mut hasher);
    let account = format!("tokens-{:016x}", hasher.finish());
    keyring::Entry::new(KEYRING_SERVICE, &account).ok()
}

fn load_tokens_from_keyring(config_path: &Path) -> Option<Vec<TokenEntry>> {
    let entry = keyring_entry(config_path)?;
    let raw = entry.get_password().ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_tokens_to_keyring(config_path: &Path, tokens: &[TokenEntry]) -> bool {
    let Some(entry) = keyring_entry(config_path) else {
        return false;
    };
    let Ok(raw) = serde_json::to_string(tokens) else {
        return false;
    };
    entry.set_password(&raw).is_ok()
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 桌面显示名（与 dlna/commands.rs 主机名取法一致）。
pub fn desktop_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "XianYu-Desktop".to_string())
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    if fill(&mut buf).is_err() {
        // 极端回退：以 uuid v4 拼接保证非空（熵由 uuid crate 自取）
        return format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        )[..bytes * 2]
            .to_string();
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// 配对码字符表：去掉易混的 I/L/O/U 与 0/1，共 30 个无歧义字符。
const PAIRING_CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTVWXYZ23456789";
/// 配对码长度：12 位（约 59 bit 熵），杜绝 6 位数字被离线暴力枚举。
pub const PAIRING_CODE_LEN: usize = 12;

fn random_code() -> String {
    let mut buf = [0u8; PAIRING_CODE_LEN];
    let _ = fill(&mut buf);
    buf.iter()
        .map(|b| PAIRING_CODE_ALPHABET[(*b as usize) % PAIRING_CODE_ALPHABET.len()] as char)
        .collect()
}

impl PairingManager {
    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join("control_channel.json");
        let cfg: PersistedConfig = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let udn = if cfg.udn.trim().is_empty() {
            uuid::Uuid::new_v4().to_string()
        } else {
            cfg.udn.clone()
        };
        // 优先从系统凭据库取 token；旧版本明文文件里的 token 迁移进凭据库后从文件清除。
        let mut tokens = load_tokens_from_keyring(&path).unwrap_or_else(|| cfg.tokens.clone());
        if tokens.len() > MAX_DEVICES {
            tokens.sort_by_key(|t| t.paired_at);
            tokens.truncate(MAX_DEVICES);
        }
        let inner = Inner {
            enabled: cfg.enabled,
            udn,
            tokens,
            pairing_code: String::new(),
            code_expires_at: None,
            failed_attempts: 0,
            locked_until: None,
        };
        let mgr = Self {
            path,
            inner: Mutex::new(inner),
        };
        // 写入时若 keyring 可用会把 token 迁入 keyring 并把文件中的 tokens 清空。
        mgr.persist();
        mgr
    }

    fn persist(&self) {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut tokens = inner.tokens.clone();
        let stored_in_keyring = !tokens.is_empty() && save_tokens_to_keyring(&self.path, &tokens);
        if stored_in_keyring {
            tokens.clear();
        }
        let cfg = PersistedConfig {
            enabled: inner.enabled,
            udn: inner.udn.clone(),
            tokens,
        };
        drop(inner);
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_vec_pretty(&cfg) {
            let _ = std::fs::write(&self.path, json);
        }
    }

    pub fn set_enabled(&self, on: bool) {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).enabled = on;
        self.persist();
    }

    pub fn is_enabled(&self) -> bool {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).enabled
    }

    pub fn udn(&self) -> String {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).udn.clone()
    }

    /// 生成新配对码，返回 (code, 有效期秒)。重新生成会清零失败计数与锁定状态。
    pub fn new_pairing_code(&self) -> (String, u64) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.pairing_code = random_code();
        inner.code_expires_at = Some(Instant::now() + CODE_TTL);
        inner.failed_attempts = 0;
        inner.locked_until = None;
        (inner.pairing_code.clone(), CODE_TTL.as_secs())
    }

    /// 当前有效配对码；过期或未生成返回 None。
    pub fn pairing_code_info(&self) -> Option<(String, u64)> {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let expires = inner.code_expires_at?;
        let left = expires.checked_duration_since(Instant::now())?;
        Some((inner.pairing_code.clone(), left.as_secs()))
    }

    pub fn devices(&self) -> Vec<TokenEntry> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).tokens.clone()
    }

    pub fn forget(&self, token: &str) -> bool {
        let removed = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let before = inner.tokens.len();
            inner.tokens.retain(|t| t.token != token);
            before != inner.tokens.len()
        };
        if removed {
            self.persist();
        }
        removed
    }
}

fn issue_token(tokens: &mut Vec<TokenEntry>, device_name: &str) -> String {
    let token = random_hex(32);
    tokens.push(TokenEntry {
        token: token.clone(),
        device_name: device_name.to_string(),
        paired_at: now_secs(),
    });
    if tokens.len() > MAX_DEVICES {
        tokens.sort_by_key(|t| t.paired_at);
        let overflow = tokens.len() - MAX_DEVICES;
        tokens.drain(..overflow);
    }
    token
}

impl HelloAuth for PairingManager {
    fn enabled(&self) -> bool {
        self.is_enabled()
    }

    fn verify_token_proof(
        &self,
        client_nonce: &str,
        device_name: &str,
        client_eph_b64: &str,
        proof: &str,
    ) -> Option<String> {
        if client_nonce.is_empty() || proof.is_empty() || client_eph_b64.is_empty() {
            return None;
        }
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.auth_blocked() {
            return None;
        }
        let matched = inner.tokens.iter().find_map(|entry| {
            let expected =
                token_client_proof(&entry.token, client_nonce, device_name, client_eph_b64)?;
            constant_time_eq_str(&expected, proof).then(|| entry.token.clone())
        });
        if let Some(token) = matched {
            inner.failed_attempts = 0;
            return Some(token);
        }
        inner.note_failure();
        None
    }

    fn verify_pairing_proof(
        &self,
        client_nonce: &str,
        server_nonce: &str,
        client_eph_b64: &str,
        server_eph_b64: &str,
        shared_secret_hex: &str,
        device_name: &str,
        proof: &str,
    ) -> Option<(String, Vec<u8>)> {
        if client_nonce.is_empty()
            || server_nonce.is_empty()
            || client_eph_b64.is_empty()
            || server_eph_b64.is_empty()
            || shared_secret_hex.is_empty()
            || proof.is_empty()
        {
            return None;
        }
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.auth_blocked() {
            return None;
        }
        let code = inner.pairing_code.clone();
        let code_valid = !code.is_empty()
            && inner
                .code_expires_at
                .map(|expires| expires > Instant::now())
                .unwrap_or(false);
        if code_valid && normalize_pairing_code(&code) == code {
            let base_key = pair_base_key(
                &code,
                client_nonce,
                server_nonce,
                client_eph_b64,
                server_eph_b64,
                shared_secret_hex,
            );
            let expected = pair_client_proof(
                &base_key,
                client_nonce,
                server_nonce,
                client_eph_b64,
                server_eph_b64,
            );
            if constant_time_eq_str(&expected, proof) {
                // 配对码一次性使用：成功后立即作废，避免被重复使用/肩窥复用。
                inner.pairing_code.clear();
                inner.code_expires_at = None;
                inner.failed_attempts = 0;
                let token = issue_token(&mut inner.tokens, device_name);
                drop(inner);
                self.persist();
                return Some((token, base_key));
            }
        }
        inner.note_failure();
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLIENT_NONCE: &str = "00112233445566778899aabbccddeeff";
    const SERVER_NONCE: &str = "ffeeddccbbaa99887766554433221100";
    const CLIENT_EPH: &str = "cHViQw==";
    const SERVER_EPH: &str = "cHViUw==";
    const SHARED_HEX: &str =
        "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "xy_ctrl_test_{tag}_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn pairing_proof(code: &str) -> String {
        let base = pair_base_key(
            code,
            CLIENT_NONCE,
            SERVER_NONCE,
            CLIENT_EPH,
            SERVER_EPH,
            SHARED_HEX,
        );
        pair_client_proof(&base, CLIENT_NONCE, SERVER_NONCE, CLIENT_EPH, SERVER_EPH)
    }

    fn verify_pairing(mgr: &PairingManager, code: &str, device: &str) -> Option<(String, Vec<u8>)> {
        let proof = pairing_proof(code);
        mgr.verify_pairing_proof(
            CLIENT_NONCE,
            SERVER_NONCE,
            CLIENT_EPH,
            SERVER_EPH,
            SHARED_HEX,
            device,
            &proof,
        )
    }

    fn verify_token(mgr: &PairingManager, token: &str, device: &str) -> Option<String> {
        let proof = token_client_proof(token, CLIENT_NONCE, device, CLIENT_EPH)?;
        mgr.verify_token_proof(CLIENT_NONCE, device, CLIENT_EPH, &proof)
    }

    #[test]
    fn pairing_flow_issues_and_persists_token() {
        let dir = temp_dir("pair");
        let mgr = PairingManager::load(&dir);
        assert!(mgr.is_enabled());

        // 未生成配对码时首配失败
        let bad = verify_pairing(&mgr, "123456", "手机");
        assert!(bad.is_none());

        let (code, ttl) = mgr.new_pairing_code();
        assert_eq!(code.len(), PAIRING_CODE_LEN);
        assert!(code.chars().all(|ch| PAIRING_CODE_ALPHABET.contains(&(ch as u8))));
        assert!(ttl >= 1800);

        // 错误码失败
        assert!(verify_pairing(&mgr, "000000", "手机").is_none());
        // 正确码成功并下发 token
        let (token, base_key) = verify_pairing(&mgr, &code, "我的手机").expect("new pairing should return token");
        assert_eq!(token.len(), 64);
        assert_eq!(base_key.len(), 32);
        assert_eq!(mgr.devices().len(), 1);

        // token 持久化：重载后可凭 token 证明重连
        let mgr2 = PairingManager::load(&dir);
        assert_eq!(verify_token(&mgr2, &token, "我的手机").as_deref(), Some(token.as_str()));
        // 错误 token 拒绝
        assert!(verify_token(&mgr2, &"ab".repeat(32), "我的手机").is_none());
        assert_eq!(mgr2.devices().len(), 1);

        // 忘记设备后 token 失效
        assert!(mgr2.forget(&token));
        assert!(!mgr2.forget(&token));
        assert!(verify_token(&mgr2, &token, "我的手机").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pairing_code_is_single_use() {
        let dir = temp_dir("single_use");
        let mgr = PairingManager::load(&dir);
        let (code, _) = mgr.new_pairing_code();
        assert!(verify_pairing(&mgr, &code, "手机一").is_some());
        // 同一配对码二次使用必须被拒绝
        assert!(verify_pairing(&mgr, &code, "手机二").is_none());
        assert_eq!(mgr.devices().len(), 1);
        assert!(mgr.pairing_code_info().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_attempts_lock_pairing_until_renewed() {
        let dir = temp_dir("lockout");
        let mgr = PairingManager::load(&dir);
        let (code, _) = mgr.new_pairing_code();
        let wrong = pairing_proof("000000000000");
        for _ in 0..MAX_FAILED_ATTEMPTS {
            assert!(mgr
                .verify_pairing_proof(
                    CLIENT_NONCE,
                    SERVER_NONCE,
                    CLIENT_EPH,
                    SERVER_EPH,
                    SHARED_HEX,
                    "猜码",
                    &wrong,
                )
                .is_none());
        }
        // 锁定期间即使配对码正确也拒绝
        assert!(verify_pairing(&mgr, &code, "正常设备").is_none());
        // 重新生成配对码会解除锁定
        let (fresh_code, _) = mgr.new_pairing_code();
        assert!(verify_pairing(&mgr, &fresh_code, "正常设备").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn device_cap_evicts_oldest() {
        let dir = temp_dir("cap");
        let mgr = PairingManager::load(&dir);
        let mut tokens = Vec::new();
        for i in 0..4 {
            let (code, _) = mgr.new_pairing_code();
            std::thread::sleep(std::time::Duration::from_millis(5));
            let (token, _) = verify_pairing(&mgr, &code, &format!("dev{i}")).unwrap();
            tokens.push(token);
        }
        assert_eq!(mgr.devices().len(), MAX_DEVICES);
        // 最旧的 dev0 被挤掉
        assert!(verify_token(&mgr, &tokens[0], "dev0").is_none());
        assert_eq!(verify_token(&mgr, &tokens[3], "dev3").as_deref(), Some(tokens[3].as_str()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn disabled_rejects_everything() {
        let dir = temp_dir("dis");
        let mgr = PairingManager::load(&dir);
        mgr.set_enabled(false);
        let (code, _) = mgr.new_pairing_code();
        assert!(verify_pairing(&mgr, &code, "d").is_none());
        assert!(verify_token(&mgr, &"ab".repeat(32), "d").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pairing_code_expires() {
        let dir = temp_dir("exp");
        let mgr = PairingManager::load(&dir);
        let (code, _) = mgr.new_pairing_code();
        // 手动把过期时间拨回过去
        {
            let mut inner = mgr.inner.lock().unwrap();
            inner.code_expires_at = Some(Instant::now() - Duration::from_secs(1));
        }
        assert!(verify_pairing(&mgr, &code, "d").is_none());
        assert!(mgr.pairing_code_info().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
