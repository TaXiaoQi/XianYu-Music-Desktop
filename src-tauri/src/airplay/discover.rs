//! AirPlay 接收端发现：mDNS browse `_raop._tcp` 与 `_airplay._tcp`。
//!
//! TXT 过滤规则（AirPlay v1 音频，无 FairPlay）：
//! - `et`（加密类型）：仅接受 `0` 或缺失（et=3 为 FairPlay，不可推流）。
//! - `ch`（声道数）：接受 `2` 或缺失。
//! - 地址取 A 记录（IPv4）；名称取 instance name；`id` 取 TXT 设备 id（缺省用地址兜底）。

use super::AirPlayDevice;
use std::collections::HashSet;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// browse 两个服务类型并按 et/ch 过滤，返回去重后的设备列表。
pub fn search_devices(timeout_ms: u64) -> Vec<AirPlayDevice> {
    let timeout = Duration::from_millis(timeout_ms.clamp(200, 10_000));
    let daemon = match mdns_sd::ServiceDaemon::new() {
        Ok(daemon) => Arc::new(daemon),
        Err(error) => {
            eprintln!("[airplay] mDNS daemon 初始化失败: {error}");
            return Vec::new();
        }
    };

    // browse 两个服务类型并按 et/ch 过滤，返回去重后的设备列表。
    const RAOP_TYPE: &str = "_raop._tcp.local.";
    const AIRPLAY_TYPE: &str = "_airplay._tcp.local.";

    let devices: Arc<Mutex<Vec<AirPlayDevice>>> = Arc::new(Mutex::new(Vec::new()));
    let seen: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));

    // 两个 browse 各自收集线程，主线程到点收敛（服务类型间互不等待）。
    let mut collectors = Vec::new();
    for service_type in [RAOP_TYPE, AIRPLAY_TYPE] {
        let Ok(receiver) = daemon.browse(service_type) else {
            eprintln!("[airplay] browse {service_type} 失败");
            continue;
        };
        let devices_for_thread = devices.clone();
        let seen_for_thread = seen.clone();
        collectors.push(std::thread::spawn(move || {
            let deadline = Instant::now() + timeout;
            while Instant::now() < deadline {
                match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(mdns_sd::ServiceEvent::ServiceResolved(info)) => {
                        if let Some(device) = resolve_service(&info) {
                            let mut seen = seen_for_thread.lock().unwrap_or_else(|e| e.into_inner());
                            if seen.insert(device.id.clone()) {
                                drop(seen);
                                devices_for_thread
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .push(device);
                            }
                        }
                    }
                    Ok(_) => continue,
                    // flume 的 Timeout / Disconnected 都视为收敛退出
                    Err(_) => break,
                }
            }
        }));
    }
    for collector in collectors {
        let _ = collector.join();
    }
    let _ = daemon.stop_browse("raop._tcp.local.");
    let _ = daemon.stop_browse("airplay._tcp.local.");
    let result = devices.lock().unwrap_or_else(|e| e.into_inner()).clone();
    result
}

/// 把已解析的 mDNS 服务转换成设备；不满足 v1 音频条件（et≠0 / ch≠2）的返回 None。
fn resolve_service(info: &mdns_sd::ServiceInfo) -> Option<AirPlayDevice> {
    let txt = info.get_properties();
    let et = txt.get_property_val_str("et");
    if let Some(et) = et {
        // 0=无加密；其余为 FairPlay 系，不可推流
        if et != "0" {
            return None;
        }
    }
    let ch = txt.get_property_val_str("ch");
    if let Some(ch) = ch {
        if ch != "2" {
            return None;
        }
    }

    // get_addresses 返回 &HashSet<IpAddr>：优先取 IPv4（AirPlay v1 音频在 IPv6 上少见）
    let ip = info
        .get_addresses()
        .iter()
        .find_map(|addr| match addr {
            IpAddr::V4(v4) => Some(v4.to_string()),
            IpAddr::V6(_) => None,
        })?;
    let id = txt
        .get_property_val_str("id")
        .unwrap_or(ip.as_str())
        .to_string();

    // instance name：全名 "<instance>._raop._tcp.local."
    let name = info
        .get_fullname()
        .split('.')
        .next()
        .unwrap_or("AirPlay 设备")
        .to_string();

    Some(AirPlayDevice {
        name,
        id,
        ip,
        port: info.get_port(),
    })
}
