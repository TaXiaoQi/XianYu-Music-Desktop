use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use super::format_reqwest_error;
use xianyu_core::error::CommandError;

#[derive(Serialize)]
pub struct PluginHttpResponse {
    pub status: u16,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[derive(Serialize)]
pub struct PluginHttpBinaryResponse {
    pub status: u16,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

/// 插件 HTTP 出站统一走共享 Core 的 SSRF 校验（含 DNS 解析检查与 fake-ip 兼容），
/// 不再在本文件维护第二份白/黑名单实现。
async fn validate_plugin_http_url(url: &str) -> Result<(), String> {
    crate::security::ssrf::validate_outbound_url(url)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn plugin_ssrf_redirect_policy(redirect_limit: u32) -> reqwest::redirect::Policy {
    crate::security::ssrf::limited_redirect_policy(redirect_limit as usize, |target| {
        crate::security::ssrf::redirect_target_allowed(target)
    })
}

/// 插件 HTTP 客户端缓存：按 (超时秒数, 重定向上限, 压缩开关) 复用连接池，
/// 免去每个请求重建 DNS 解析器（pinned resolver 零缓存）、TLS 上下文与 TCP 连接的开销。
/// redirect policy 与超时都是 Client 级配置，故必须进缓存 key。
type ClientCacheKey = (Option<u64>, u32, bool);

static PLUGIN_HTTP_CLIENTS: OnceLock<Mutex<HashMap<ClientCacheKey, reqwest::Client>>> =
    OnceLock::new();

fn client_cache() -> &'static Mutex<HashMap<ClientCacheKey, reqwest::Client>> {
    PLUGIN_HTTP_CLIENTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 代理切换时清空缓存（由 netproxy::clear_plugin_http_clients 调用），下次请求按新代理重建。
pub(crate) fn clear_cached_http_clients() {
    if let Ok(mut guard) = client_cache().lock() {
        guard.clear();
    }
}

fn cached_plugin_http_client(
    timeout_secs: Option<u64>,
    redirect_limit: u32,
    compression: bool,
) -> Result<reqwest::Client, String> {
    let map = client_cache();
    let key = (timeout_secs, redirect_limit, compression);
    if let Ok(guard) = map.lock() {
        if let Some(client) = guard.get(&key) {
            return Ok(client.clone());
        }
    }
    let mut builder = crate::netproxy::client_builder()
        .redirect(plugin_ssrf_redirect_policy(redirect_limit))
        .dns_resolver(crate::security::ssrf::pinned_dns_resolver())
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
    if compression {
        builder = builder.gzip(true).brotli(true).deflate(true);
    }
    if let Some(secs) = timeout_secs {
        builder = builder.timeout(Duration::from_secs(secs));
    }
    let client = builder.build().map_err(|error| error.to_string())?;
    if let Ok(mut guard) = map.lock() {
        guard.insert(key, client.clone());
    }
    Ok(client)
}

#[tauri::command]
pub async fn plugin_http_request(
    method: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout: Option<u64>,
    follow: Option<u32>,
) -> Result<PluginHttpResponse, CommandError> {
    validate_plugin_http_url(&url)
        .await
        .map_err(CommandError::invalid_argument)?;
    let method = reqwest::Method::from_bytes(method.trim().as_bytes())
        .map_err(|error| CommandError::invalid_argument(error.to_string()))?;

    let redirect_limit = follow.unwrap_or(10);
    let timeout_secs = timeout.unwrap_or(30);
    let client = cached_plugin_http_client(
        if timeout_secs == 0 { None } else { Some(timeout_secs) },
        redirect_limit,
        true,
    )?;

    let mut request = client.request(method, &url);
    if let Some(headers) = headers {
        for (key, value) in headers {
            if key.trim().is_empty() || value.trim().is_empty() {
                continue;
            }
            request = request.header(key, value);
        }
    }
    if let Some(body) = body {
        request = request.body(body);
    }

    let mut response = request.send().await.map_err(format_reqwest_error)?;
    let status = response.status().as_u16();
    let final_url = response.url().to_string();
    let mut response_headers = HashMap::new();
    for (key, value) in response.headers().iter() {
        if let Ok(value) = value.to_str() {
            response_headers.insert(key.as_str().to_string(), value.to_string());
        }
    }
    const MAX_BODY_SIZE: usize = 50 * 1024 * 1024;
    let body = {
        let mut buf = Vec::with_capacity(4096);
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    if buf.len() + chunk.len() > MAX_BODY_SIZE {
                        return Err(CommandError::invalid_argument(format!(
                            "响应体超过大小上限（{} 字节）",
                            MAX_BODY_SIZE
                        )));
                    }
                    buf.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(e) => return Err(CommandError::network(format_reqwest_error(e))),
            }
        }
        String::from_utf8(buf).unwrap_or_else(|_| "[INVALID_UTF8]".to_string())
    };

    Ok(PluginHttpResponse {
        status,
        url: final_url,
        headers: response_headers,
        body,
    })
}

#[tauri::command]
pub async fn plugin_http_request_binary(
    method: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout: Option<u64>,
    follow: Option<u32>,
) -> Result<PluginHttpBinaryResponse, CommandError> {
    use base64::{engine::general_purpose, Engine as _};

    validate_plugin_http_url(&url)
        .await
        .map_err(CommandError::invalid_argument)?;
    let method = reqwest::Method::from_bytes(method.trim().as_bytes())
        .map_err(|error| CommandError::invalid_argument(error.to_string()))?;

    let redirect_limit = follow.unwrap_or(10);
    let timeout_secs = timeout.unwrap_or(30);
    let client = cached_plugin_http_client(
        if timeout_secs == 0 { None } else { Some(timeout_secs) },
        redirect_limit,
        false,
    )?;

    let mut request = client.request(method, &url);
    if let Some(headers) = headers {
        for (key, value) in headers {
            if key.trim().is_empty() || value.trim().is_empty() {
                continue;
            }
            request = request.header(key, value);
        }
    }
    if let Some(body) = body {
        request = request.body(body);
    }

    let mut response = request.send().await.map_err(format_reqwest_error)?;
    let status = response.status().as_u16();
    let final_url = response.url().to_string();
    let mut response_headers = HashMap::new();
    for (key, value) in response.headers().iter() {
        if let Ok(value) = value.to_str() {
            response_headers.insert(key.as_str().to_string(), value.to_string());
        }
    }
    const MAX_BODY_SIZE: usize = 50 * 1024 * 1024;
    let body_base64 = {
        let mut buf = Vec::with_capacity(4096);
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    if buf.len() + chunk.len() > MAX_BODY_SIZE {
                        return Err(CommandError::invalid_argument(format!(
                            "响应体超过大小上限（{} 字节）",
                            MAX_BODY_SIZE
                        )));
                    }
                    buf.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(e) => return Err(CommandError::network(format_reqwest_error(e))),
            }
        }
        general_purpose::STANDARD.encode(&buf)
    };

    Ok(PluginHttpBinaryResponse {
        status,
        url: final_url,
        headers: response_headers,
        body_base64,
    })
}
