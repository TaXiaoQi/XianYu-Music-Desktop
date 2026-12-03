//! mDNS 宣告（AirPlay v1 音频接收端，`_raop._tcp`）。
//!
//! TXT 最小集（shairport-sync 系发送端实际读取的字段）：
//! ch=2（双声道）、et=0（无 FairPlay）、cn=0,1（PCM/ALAC）、vs=130（v1 协议版本）、
//! sr=44100、ss=16、tp=UDP（传输方式）。instance name 带 MAC 风格 id 后缀
//! （AirPlay 约定 instance 名 = 显示名@MAC，去 @ 前为显示名）。

use mdns_sd::{ServiceDaemon, ServiceInfo};

/// 注册 `_raop._tcp` 服务。返回 ServiceInfo（drop 前保持注册）。
pub fn register(instance_name: &str, rtsp_port: u16) -> Result<ServiceInfo, String> {
    let hostname = "xianyu-receiver.local.";
    // 设备 id：本机主网卡 MAC 不可移植，用主机名哈希稳定生成（唯一性即可）
    let mac = {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut hasher = DefaultHasher::new();
        hostname.hash(&mut hasher);
        format!("{:012x}", hasher.finish())
    };

    let display_name = instance_name.trim();
    let service_instance = format!("{display_name}@{mac}._raop._tcp.local.");

    let txt = [
        ("ch", "2"),
        ("cn", "0,1"),
        ("et", "0"),
        ("sv", "false"),
        ("vs", "130"),
        ("sr", "44100"),
        ("ss", "16"),
        ("tp", "UDP"),
        ("md", "0,2"),
        ("am", "XianYu Music"),
        ("vn", "65537"),
        ("da", "true"),
    ];

    let info = ServiceInfo::new(
        "_raop._tcp.local.",
        &service_instance,
        hostname,
        "0.0.0.0",
        rtsp_port,
        Some(txt.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()),
    )
    .map_err(|e| format!("AirPlay 接收端 ServiceInfo 构建失败: {e}"))?;

    let daemon = ServiceDaemon::new()
        .map_err(|e| format!("AirPlay 接收端 mDNS daemon 启动失败: {e}"))?;
    daemon
        .register(info.clone())
        .map_err(|e| format!("AirPlay 接收端 mDNS 注册失败: {e}"))?;
    // daemon 有意常驻（注册随进程存续）
    std::mem::forget(daemon);
    Ok(info)
}
