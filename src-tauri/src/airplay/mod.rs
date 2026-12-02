//! AirPlay v1 (RAOP) 音频发送端：mDNS 发现 + RTSP 会话 + ALAC/RTP 推流。
//!
//! 协议范围（业界通行做法，shairport-sync 同款）：
//! - 仅 AirPlay v1 纯音频（et=0 无 FairPlay）；AirPlay 2 加密音流无法实现。
//! - 模型为「接管式」推流：会话期间本地播放静音，进度/音量由命令层路由到会话，
//!   与 DLNA 投屏的前端语义一致。
//!
//! 模块划分：
//! - [discover]：mDNS browse `_raop._tcp` / `_airplay._tcp`，过滤 et≠0。
//! - [raop]：RTSP 握手（OPTIONS/ANNOUNCE/SETUP/RECORD）+ RTP 音频/timing UDP + 会话线程。
//! - [source]：会话数据源（MediaPayload → PCM 44100Hz/2ch/i16，本地文件与 http 直链），
//!   由 raop.rs push_media 消费。
//! - [alac]：vendored Apple ALAC 编码器 FFI（Apache-2.0，`vendor/alac-encoder/`）。
//! - [commands]：Tauri 命令层（镜像 dlna/commands.rs 签名风格）。

pub mod alac;
pub mod commands;
pub mod discover;
pub mod format_bridge;
pub mod raop;
pub mod source;

use crate::dlna::MediaPayload;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 发现的 AirPlay 音频接收设备（字段名冻结，前端 camelCase）。
/// 需要 Deserialize：作为 #[tauri::command] 参数由前端回传（connect/cast_set_uri）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AirPlayDevice {
    /// 显示名（mDNS instance name）。
    pub name: String,
    /// 稳定标识（MAC/设备 id，来自 TXT `id`）。
    pub id: String,
    /// 地址（IPv4 点分十进制）。
    pub ip: String,
    /// RTSP 端口。
    pub port: u16,
}

/// 会话控制命令（会话线程经 mpsc 消费）。
pub enum SessionCommand {
    StartPlayback { media: MediaPayload, start_secs: f64 },
    Pause,
    Resume,
    Seek { secs: f64 },
    SetVolume,
    Stop,
}

/// 会话共享状态（命令层读取，会话线程写入）。
#[derive(Default)]
pub struct SessionShared {
    /// 已推送的交错样本数（按 44100Hz × 2ch 刻度）。
    pub position_samples: AtomicU64,
    /// 当前曲目时长（f64 秒位模式）。
    pub duration_bits: AtomicU64,
    pub playing: AtomicBool,
    /// 已建立 RAOP 会话（连接成功后置位）。
    pub connected: AtomicBool,
    /// 握手/断线重连窗口（前端轮询宽限：不抛错不重置）。
    pub reconnecting: AtomicBool,
    /// 会话最终死亡（握手重试耗尽；get_state 报未连接，前端走既有重置路径）。
    pub dead: AtomicBool,
    pub volume_percent: AtomicU32,
    /// 累计重传请求数（接收端检测到 seq 缺口）。
    pub retransmit_requests: AtomicU64,
    /// 累计实际重发的 RTP 包数。
    pub retransmit_packets: AtomicU64,
}

impl SessionShared {
    pub fn position_secs(&self) -> f64 {
        let samples = self.position_samples.load(Ordering::Relaxed);
        samples as f64 / (44_100.0 * 2.0)
    }

    pub fn duration_secs(&self) -> f64 {
        f64::from_bits(self.duration_bits.load(Ordering::Relaxed))
    }
}

struct SessionHandle {
    device: AirPlayDevice,
    cmd_tx: std::sync::mpsc::Sender<SessionCommand>,
    shared: Arc<SessionShared>,
}

/// AirPlay 发送端单例（会话至多一个：新连接顶替旧会话）。
pub struct AirPlayCore {
    session: Mutex<Option<SessionHandle>>,
}

impl AirPlayCore {
    fn shared() -> &'static Self {
        static CORE: std::sync::OnceLock<AirPlayCore> = std::sync::OnceLock::new();
        CORE.get_or_init(|| AirPlayCore {
            session: Mutex::new(None),
        })
    }

    /// 建立会话；已有会话先静默终止（顶替语义）。
    pub fn connect(device: AirPlayDevice) -> Result<(), String> {
        let (cmd_tx, cmd_rx) = std::sync::mpsc::channel::<SessionCommand>();
        let shared = Arc::new(SessionShared {
            volume_percent: AtomicU32::new(100),
            ..SessionShared::default()
        });
        // 握手在会话线程里做（阻塞式网络 IO），connect 命令先返回、
        // 结果经 shared.connected / 前端 airplay_get_state 轮询确认。
        let device_for_thread = device.clone();
        let shared_for_thread = shared.clone();
        std::thread::Builder::new()
            .name(format!("airplay-session-{}", device.id))
            .spawn(move || {
                raop::run_session(device_for_thread, cmd_rx, shared_for_thread);
            })
            .map_err(|e| format!("AirPlay 会话线程启动失败: {e}"))?;

        let mut guard = Self::shared().session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = guard.take() {
            let _ = old.cmd_tx.send(SessionCommand::Stop);
        }
        *guard = Some(SessionHandle {
            device,
            cmd_tx,
            shared,
        });
        Ok(())
    }

    /// 断开会话：静默终止当前会话线程（teardown RAOP）。
    pub fn disconnect() -> Result<(), String> {
        let mut guard = Self::shared().session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = guard.take() {
            let _ = old.cmd_tx.send(SessionCommand::Stop);
        }
        Ok(())
    }

    /// 诊断快照（音频诊断面板轮询；未连接为 None）。
    pub fn diagnostics() -> Option<crate::player::audio_diagnostics::AirPlayDiagnostics> {
        let guard = Self::shared().session.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().map(|handle| {
            let shared = &handle.shared;
            crate::player::audio_diagnostics::AirPlayDiagnostics {
                device_name: Some(handle.device.name.clone()),
                device_id: Some(handle.device.id.clone()),
                connected: shared.connected.load(Ordering::Relaxed),
                reconnecting: shared.reconnecting.load(Ordering::Relaxed),
                position_secs: shared.position_secs(),
                duration_secs: shared.duration_secs(),
                volume_percent: shared.volume_percent.load(Ordering::Relaxed),
                retransmit_requests: shared.retransmit_requests.load(Ordering::Relaxed),
                retransmit_packets: shared.retransmit_packets.load(Ordering::Relaxed),
            }
        })
    }

    fn dispatch<F>(&self, f: F) -> Result<(), String>
    where
        F: FnOnce(&SessionHandle) -> Result<(), String>,
    {
        let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let Some(handle) = guard.as_ref() else {
            return Err("AirPlay 未连接".into());
        };
        f(handle)
    }

    pub fn start_playback(media: MediaPayload, start_secs: f64, duration_secs: f64) -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .shared
                .duration_bits
                .store(duration_secs.to_bits(), Ordering::Relaxed);
            handle
                .cmd_tx
                .send(SessionCommand::StartPlayback {
                    media,
                    start_secs,
                })
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    pub fn pause() -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .cmd_tx
                .send(SessionCommand::Pause)
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    pub fn resume() -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .cmd_tx
                .send(SessionCommand::Resume)
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    pub fn seek(secs: f64) -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .cmd_tx
                .send(SessionCommand::Seek { secs })
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    pub fn set_volume(percent: u8) -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .shared
                .volume_percent
                .store(u32::from(percent), Ordering::Relaxed);
            handle
                .cmd_tx
                .send(SessionCommand::SetVolume)
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    pub fn stop() -> Result<(), String> {
        Self::shared().dispatch(|handle| {
            handle
                .cmd_tx
                .send(SessionCommand::Stop)
                .map_err(|e| format!("AirPlay 命令发送失败: {e}"))
        })
    }

    /// 会话状态快照（字段名冻结）。
    pub fn get_state() -> AirPlaySessionState {
        let guard = Self::shared().session.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(handle) if !handle.shared.dead.load(Ordering::Relaxed) => AirPlaySessionState {
                device: Some(handle.device.clone()),
                connected: handle.shared.connected.load(Ordering::Relaxed),
                reconnecting: handle.shared.reconnecting.load(Ordering::Relaxed),
                playing: handle.shared.playing.load(Ordering::Relaxed),
                position_secs: handle.shared.position_secs(),
                duration_secs: handle.shared.duration_secs(),
                volume_percent: handle.shared.volume_percent.load(Ordering::Relaxed) as u8,
            },
            _ => AirPlaySessionState {
                device: None,
                connected: false,
                reconnecting: false,
                playing: false,
                position_secs: 0.0,
                duration_secs: 0.0,
                volume_percent: 100,
            },
        }
    }
}

/// 会话状态快照（字段名冻结，前端 camelCase）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirPlaySessionState {
    pub device: Option<AirPlayDevice>,
    pub connected: bool,
    /// 断线重连/握手窗口中：前端应宽限等待而非立即判死重置。
    pub reconnecting: bool,
    pub playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub volume_percent: u8,
}
