use crate::security::{path_validator, ssrf};
use std::time::Duration;
use tauri::Manager;
use xianyu_core::error::CommandError;

#[tauri::command]
pub async fn check_update_by_rust(owner: String, repo: String) -> Result<String, CommandError> {
    let url = format!("https://api.github.com/repos/{owner}/{repo}/releases/latest"); // 最新版本地址

    let client = crate::netproxy::client_builder()
        .timeout(Duration::from_secs(10))
        .dns_resolver(crate::security::ssrf::pinned_dns_resolver())
        .user_agent("XianYuMusic-Updater")
        .build()
        .map_err(|e| CommandError::network(format!("创建更新请求失败: {e}")))?;

    client
        .get(&url) // GET 请求
        .header("Accept", "application/vnd.github+json") // GitHub API 格式
        .send()
        .await
        .map_err(|e| CommandError::network(format!("请求更新接口失败: {e}")))?
        .error_for_status()
        .map_err(|e| CommandError::network(format!("更新接口返回错误状态: {e}")))?
        .text()
        .await
        .map_err(|e| CommandError::network(format!("读取更新数据失败: {e}")))
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct DownloadProgress { // DownloadProgress
    pub progress: f64,
    pub downloaded: u64,
    pub total: u64,
    pub speed: f64,
}

/// 从 Content-Disposition 或 URL（含最终重定向地址）推断安装包扩展名。
/// 外链代理（/api/dl）场景原始 URL 不含扩展名，需借响应头识别真实文件类型。
fn detected_installer_ext(content_disposition: &str, url_haystack: &str) -> Option<&'static str> {
    const ALLOWED: [&str; 6] = ["msi", "exe", "deb", "rpm", "appimage", "dmg"];
    let cd = content_disposition.to_lowercase();
    ALLOWED
        .into_iter()
        .find(|e| cd.contains(&format!(".{e}")))
        .or_else(|| {
            ALLOWED
                .into_iter()
                .find(|e| url_haystack.contains(&format!(".{e}")))
        })
}

/// 更新包下载体积上限（1 GiB），防止异常/恶意响应写满磁盘。
const MAX_UPDATE_DOWNLOAD_BYTES: u64 = 1024 * 1024 * 1024;

/// 仅当 URL 精确指向 github.com 时才改走镜像代理，避免子串匹配把任意域名改写。
fn rewrite_github_download_url(raw: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str()? != "github.com" {
        return None;
    }
    if !parsed.path().starts_with('/') || parsed.path() == "/" {
        return None;
    }
    Some(format!("https://gh-proxy.com/{}", raw))
}

#[tauri::command]
pub async fn download_update_file(
    app_handle: tauri::AppHandle,
    url: String,
    expected_sha256: Option<String>,
) -> Result<String, CommandError> {
    use sha2::{Digest, Sha256};
    use std::time::Instant;
    use tauri::{Manager, Emitter};
    use tokio::fs::{File};
    use tokio::io::{AsyncWriteExt};

    let client = crate::netproxy::client_builder()
        .timeout(Duration::from_secs(300))
        .redirect(ssrf::ssrf_redirect_policy())
        .dns_resolver(crate::security::ssrf::pinned_dns_resolver())
        .user_agent("XianYuMusic-Updater")
        .build()
        .map_err(|e| CommandError::network(format!("创建下载请求客户端失败: {e}")))?;

    let download_url = rewrite_github_download_url(&url).unwrap_or_else(|| url.clone());
    let download_url = ssrf::validate_outbound_url(&download_url)
        .await
        .map_err(|e| CommandError::invalid_argument(format!("更新包下载链接校验失败: {e}")))?
        .to_string();
    if !download_url.starts_with("https://") {
        return Err(CommandError::invalid_argument("更新包下载仅支持 https 链接"));
    }

    let response = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| CommandError::network(format!("发送下载请求失败: {e}")))?;
    if !response.status().is_success() {
        return Err(CommandError::network(format!(
            "下载服务器返回错误状态: {}",
            response.status()
        )));
    }

    let total_size = response.content_length().unwrap_or(0);
    let content_disposition = response
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let download_dir = app_handle
        .path()
        .download_dir()
        .map_err(|e| CommandError::io(e.to_string()))?;

    // 外链代理 URL 无扩展名：优先按响应头 Content-Disposition 推断真实扩展名，
    // 再退回最终重定向 URL / 原始 URL，最后沿用默认 .msi 兜底
    let url_lower = url.to_lowercase();
    let final_url_lower = response.url().to_string().to_lowercase();
    let url_haystack = format!("{url_lower} {final_url_lower}");
    let portable = url_lower.contains("portable");
    let filename = match detected_installer_ext(&content_disposition, &url_haystack) {
        Some("msi") if portable => "XianYu.Player_Setup_Portable.msi",
        Some("msi") => "XianYu.Player_Setup_Standard.msi",
        Some("exe") if portable => "XianYu.Player_Setup_Portable.exe",
        Some("exe") => "XianYu.Player_Setup_Standard.exe",
        Some("deb") => "XianYu.Player_Setup.deb",
        Some("rpm") => "XianYu.Player_Setup.rpm",
        Some("appimage") => "XianYu.Player_Setup.AppImage",
        Some("dmg") => "XianYu.Player_Setup.dmg",
        _ => "XianYu.Player_Setup.msi",
    };
    if total_size > MAX_UPDATE_DOWNLOAD_BYTES {
        return Err(CommandError::invalid_argument(format!(
            "更新包过大（{} 字节，上限 {} 字节）",
            total_size, MAX_UPDATE_DOWNLOAD_BYTES
        )));
    }
    let dest_path = download_dir.join(filename);

    let mut file = File::create(&dest_path)
        .await
        .map_err(|e| CommandError::io(format!("创建目标文件失败: {e}")))?;
    let mut downloaded: u64 = 0;
    let start_time = Instant::now();
    let mut last_emit = Instant::now();
    let mut hasher = Sha256::new();

    let mut response = response;
    let download_result: Result<(), CommandError> = async {
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| CommandError::network(format!("下载数据分块失败: {e}")))?
        {
            downloaded += chunk.len() as u64;
            if downloaded > MAX_UPDATE_DOWNLOAD_BYTES {
                return Err(CommandError::invalid_argument(format!(
                    "更新包超过大小上限（{} 字节）",
                    MAX_UPDATE_DOWNLOAD_BYTES
                )));
            }
            hasher.update(&chunk);
            file.write_all(&chunk)
                .await
                .map_err(|e| CommandError::io(format!("写入文件失败: {e}")))?;

            let now = Instant::now();
            if now.duration_since(last_emit).as_millis() >= 100 || downloaded == total_size {
                let elapsed = start_time.elapsed().as_secs_f64();
                let speed = if elapsed > 0.0 {
                    downloaded as f64 / elapsed
                } else {
                    0.0
                };
                let progress = if total_size > 0 {
                    (downloaded as f64 / total_size as f64) * 100.0
                } else {
                    0.0
                };

                let payload = DownloadProgress {
                    progress,
                    downloaded,
                    total: total_size,
                    speed,
                };
                let _ = app_handle.emit("update-download-progress", payload);
                last_emit = now;
            }
        }
        file.flush()
            .await
            .map_err(|e| CommandError::io(format!("刷新文件缓存失败: {e}")))?;
        Ok(())
    }
    .await;

    if let Err(err) = download_result {
        drop(file);
        let _ = tokio::fs::remove_file(&dest_path).await;
        return Err(err);
    }

    if let Some(expected) = expected_sha256
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(expected) {
            drop(file);
            let _ = tokio::fs::remove_file(&dest_path).await;
            return Err(CommandError::invalid_argument(format!(
                "更新包完整性校验失败（期望 {expected}，实际 {actual}）"
            )));
        }
    }

    Ok(dest_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn is_store_build() -> bool {
    #[cfg(feature = "store-build")]
    let store = true;
    #[cfg(all(not(feature = "store-build"), target_os = "windows"))]
    let store = {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentPackageFullName(len: *mut u32, buf: *mut u16) -> i32;
        }
        const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
        let mut len: u32 = 0;
        let rc = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
        if rc == ERROR_INSUFFICIENT_BUFFER && len > 0 {
            let mut buf = vec![0u16; len as usize];
            let rc2 = unsafe { GetCurrentPackageFullName(&mut len, buf.as_mut_ptr()) };
            rc2 == 0
        } else {
            false
        }
    };
    #[cfg(all(not(feature = "store-build"), not(target_os = "windows")))]
    let store = false;
    store
}

/// 以管理员身份（UAC 提权）启动安装程序，不经过 shell 解析命令行。
#[cfg(windows)]
fn shell_execute_runas_windows(file: &str, params: &str) -> Result<(), CommandError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide(value: &str) -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let verb = wide("runas");
    let file_w = wide(file);
    let params_w = wide(params);
    // SAFETY: 所有字符串均为以 NUL 结尾的 UTF-16 缓冲区，生命周期覆盖调用。
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file_w.as_ptr(),
            params_w.as_ptr(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = result as isize;
    if code <= 32 {
        return Err(CommandError::io(format!(
            "启动安装程序失败（ShellExecuteW 错误码 {code}）"
        )));
    }
    Ok(())
}

#[tauri::command]
pub fn run_installer(app_handle: tauri::AppHandle, path: String) -> Result<(), CommandError> {
    use std::process::{Command};

    let download_dir = app_handle
        .path()
        .download_dir()
        .map_err(|e| CommandError::io(format!("获取下载目录失败: {e}")))?;

    let validated = path_validator::validate_path_in_dir(&path, &download_dir)
        .map_err(CommandError::invalid_argument)?;

    let ext = validated
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    #[cfg(windows)]
    let ext_allowed = ext == "msi" || ext == "exe";
    #[cfg(target_os = "linux")]
    let ext_allowed = ext == "deb" || ext == "rpm" || ext == "appimage";
    #[cfg(target_os = "macos")]
    let ext_allowed = ext == "dmg";
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let ext_allowed = false;

    if !ext_allowed {
        return Err(CommandError::invalid_argument(format!(
            "仅允许运行当前平台支持的安装包（Windows: .msi/.exe；Linux: .deb/.rpm/.AppImage；macOS: .dmg），当前扩展名: .{ext}"
        )));
    }

    if !validated.is_file() {
        return Err(CommandError::not_found(format!(
            "安装程序文件不存在: {}",
            validated.display()
        )));
    }

    let path_str = validated.to_string_lossy().to_string();

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if ext == "msi" {
            // /qb-! 被动化：只显示基础进度条（不可取消）。
            // 直接以参数数组启动 msiexec（不经过 cmd，避免命令元字符注入）；
            // msiexec 客户端进程会等待安装完成，再由后台线程拉起新版应用。
            let current_exe =
                std::env::current_exe().map_err(|e| CommandError::io(format!("获取应用路径失败: {e}")))?;
            let mut child = Command::new("msiexec")
                .args(["/i", &path_str, "/qb-!"])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| CommandError::io(format!("启动 MSI 安装程序失败: {e}")))?;
            std::thread::spawn(move || {
                if child.wait().map(|status| status.success()).unwrap_or(false) {
                    let _ = Command::new(current_exe).spawn();
                }
            });
        } else {
            // NSIS 安装器（perMachine）要求管理员权限，CreateProcess 直接启动会报
            // ERROR_ELEVATION_REQUIRED (740)。改用 ShellExecuteW("runas") 触发 UAC 提权，
            // 不经过 cmd 拼命令行，路径中的 & ^ % 等字符不会被当作命令分隔符。
            // /P 被动模式（仅进度条），/R 安装成功后自动重启应用。
            shell_execute_runas_windows(&path_str, "/P /R")?;
        }
    }

    #[cfg(target_os = "linux")]
    {
        let _ = &ext;
        if ext == "appimage" {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = std::fs::metadata(&validated)
                    .map_err(|e| CommandError::io(format!("读取安装包信息失败: {e}")))?
                    .permissions();
                if perms.mode() & 0o111 == 0 {
                    perms.set_mode(perms.mode() | 0o111);
                    std::fs::set_permissions(&validated, perms)
                        .map_err(|e| CommandError::io(format!("设置执行权限失败: {e}")))?;
                }
            }
            Command::new(&path_str)
                .spawn()
                .map_err(|e| CommandError::io(format!("启动 AppImage 失败: {e}")))?;
        } else {
            Command::new("xdg-open")
                .arg(&path_str)
                .spawn()
                .map_err(|e| CommandError::io(format!("启动系统安装器失败: {e}")))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        let script = "#!/bin/sh\n\
            # XianYu Music 应用内更新安装脚本（参数: $1=dmg 路径）\n\
            sleep 2\n\
            MOUNT=$(hdiutil attach -nobrowse -readonly \"$1\" | grep -o '/Volumes/.*' | head -1)\n\
            if [ -z \"$MOUNT\" ]; then\n\
              exit 1\n\
            fi\n\
            APP=$(find \"$MOUNT\" -maxdepth 2 -name '*.app' -print | head -1)\n\
            if [ -n \"$APP\" ]; then\n\
              TARGET=\"/Applications/$(basename \"$APP\")\"\n\
              rm -rf \"$TARGET\"\n\
              cp -R \"$APP\" \"/Applications/\"\n\
              open \"$TARGET\"\n\
            fi\n\
            hdiutil detach \"$MOUNT\" >/dev/null 2>&1 || true\n";
        let script_path = std::env::temp_dir().join("xianyu_update_install.sh");
        std::fs::write(&script_path, script).map_err(|e| CommandError::io(format!("写入安装脚本失败: {e}")))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755));
        }
        Command::new("/bin/sh")
            .arg(&script_path)
            .arg(&path_str)
            .spawn()
            .map_err(|e| CommandError::io(format!("启动更新脚本失败: {e}")))?;
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = &ext;
        let _ = &path_str;
        return Err(CommandError::unsupported("当前平台不支持应用内安装更新"));
    }

    Ok(())
}
