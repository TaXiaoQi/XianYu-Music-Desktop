use crate::error::CommandError;
use keyring::Entry;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};
use xianyu_core::music::auth::{
    self, signed_post_with_client, DEFAULT_API_SECRET,
};

// 签名密钥/后端地址/时间校准/签名 POST 重试等逻辑统一在
// XianYu-Music-Core `xianyu_core::music::auth`；此文件只保留桌面专属的
// HTTP 栈（netproxy 系统代理 + SSRF 防护）与 keyring 凭证存储适配。

const KEYRING_SERVICE: &str = "xianyu-music";
const KEYRING_ACCOUNT: &str = "auth-token";

static HTTP_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

fn http_client() -> &'static Result<reqwest::Client, String> {
    HTTP_CLIENT.get_or_init(|| {
        crate::netproxy::client_builder()
            .redirect(crate::security::ssrf::ip_literal_redirect_policy())
            .dns_resolver(crate::security::ssrf::pinned_dns_resolver())
            .build()
            .map_err(|e| format!("构建 HTTP 客户端失败: {e}"))
    })
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("获取应用数据目录失败: {e}"))
}

fn user_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("auth");
    fs::create_dir_all(&dir).map_err(|e| format!("创建 auth 目录失败: {e}"))?;
    Ok(dir.join("user.json"))
}

fn read_token_from_keyring() -> Option<String> {
    match Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
        Ok(entry) => entry.get_password().ok(),
        Err(_) => None,
    }
}

fn save_token_to_keyring(token: &str) -> Result<(), String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|e| format!("keyring 初始化失败: {e}"))?;
    entry
        .set_password(token)
        .map_err(|e| format!("keyring 写入失败: {e}"))
}

fn delete_token_from_keyring() -> Result<(), String> {
    match Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
        Ok(entry) => match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(_) => Ok(()),
        },
        Err(e) => Err(format!("keyring 初始化失败: {e}")),
    }
}

#[derive(Serialize)]
pub struct AuthCredentials {
    pub token: String,
    pub user: Value,
}

#[tauri::command]
pub async fn authed_request(
    app_handle: AppHandle,
    action: String,
    body: Value,
    fetch_timeout_ms: Option<u64>,
) -> Result<Value, CommandError> {
    let dir = data_dir(&app_handle).map_err(CommandError::io)?;
    let base_url = auth::get_auth_base_url(&dir)?;
    let base_url = base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err(CommandError::invalid_argument(
            "未配置账号服务器地址，请在设置中填写后端服务器地址",
        ));
    }
    let url = format!(
        "{}/?action={}",
        base_url,
        urlencoding::encode(&action)
    );
    let api_secret = auth::get_auth_api_secret(&dir)?;
    let client = http_client().as_ref().map_err(CommandError::network)?;

    signed_post_with_client(
        &dir,
        client,
        &url,
        &action,
        body,
        fetch_timeout_ms,
        &api_secret,
    )
    .await
    .map_err(CommandError::network)
}

#[tauri::command]
pub async fn save_auth_credentials(
    app_handle: AppHandle,
    token: String,
    user: Value,
) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || save_token_to_keyring(&token))
        .await
        .map_err(|e| CommandError::internal(format!("keyring 写入失败: {e}")))??;

    let user_path = user_file_path(&app_handle)?;
    let user_json = serde_json::to_string_pretty(&user)
        .map_err(|e| CommandError::internal(format!("user 序列化失败: {e}")))?;
    fs::write(&user_path, user_json).map_err(|e| CommandError::io(format!("user 文件写入失败: {e}")))?;

    Ok(())
}

#[tauri::command]
pub async fn get_auth_credentials(
    app_handle: AppHandle,
) -> Result<Option<AuthCredentials>, CommandError> {
    let token = tauri::async_runtime::spawn_blocking(read_token_from_keyring)
        .await
        .map_err(|e| CommandError::internal(format!("keyring 读取失败: {e}")))?;

    let Some(token) = token else {
        return Ok(None);
    };

    let user_path = user_file_path(&app_handle)?;
    let user: Value = if user_path.exists() {
        let content = fs::read_to_string(&user_path)
            .map_err(|e| CommandError::io(format!("user 文件读取失败: {e}")))?;
        serde_json::from_str(&content)
            .map_err(|e| CommandError::invalid_argument(format!("user JSON 解析失败: {e}")))?
    } else {
        Value::Null
    };

    Ok(Some(AuthCredentials { token, user }))
}

#[tauri::command]
pub async fn clear_auth_credentials(app_handle: AppHandle) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(delete_token_from_keyring)
        .await
        .map_err(|e| CommandError::internal(format!("keyring 删除失败: {e}")))??;

    let user_path = user_file_path(&app_handle)?;
    if user_path.exists() {
        let _ = fs::remove_file(&user_path);
    }

    Ok(())
}

#[tauri::command]
pub async fn set_auth_base_url(app_handle: AppHandle, base_url: String) -> Result<(), CommandError> {
    let dir = data_dir(&app_handle).map_err(CommandError::io)?;
    auth::set_auth_base_url(&dir, base_url)
}

#[tauri::command]
pub async fn get_auth_base_url(app_handle: AppHandle) -> Result<String, CommandError> {
    let dir = data_dir(&app_handle).map_err(CommandError::io)?;
    auth::get_auth_base_url(&dir)
}

#[tauri::command]
pub async fn set_auth_api_secret(app_handle: AppHandle, api_secret: String) -> Result<(), CommandError> {
    let dir = data_dir(&app_handle).map_err(CommandError::io)?;
    auth::set_auth_api_secret(&dir, api_secret)
}

#[tauri::command]
pub async fn get_auth_api_secret(app_handle: AppHandle) -> Result<String, CommandError> {
    let dir = data_dir(&app_handle).map_err(CommandError::io)?;
    let secret = auth::get_auth_api_secret(&dir)?;
    Ok(if secret == DEFAULT_API_SECRET {
        String::new()
    } else {
        secret
    })
}
