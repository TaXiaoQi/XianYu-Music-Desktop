//! AirPlay v1 音频接收端：本机作为 AirPlay 音箱出现在局域网，iPhone/iTunes
//! 可直接推流过来播放。与推流端（会话接管本地播放）不同，接收端音频走
//! 独立 rodio Sink（共享输出），不占用独占会话。
//!
//! 模块划分：
//! - [advertise]：mDNS register `_raop._tcp`（TXT 最小集：ch=2 et=0 vs=130）。
//! - [rtsp_server]：RTSP TCP 服务端（OPTIONS/ANNOUNCE/SETUP/RECORD/FLUSH/
//!   TEARDOWN/SET_PARAMETER-volume），复用 raop.rs 的端口解析语义（方向相反：
//!   我们宣告 UDP 端口，推流端连入）。
//! - [audio_rx]：UDP 收 RTP 音频→按 seq 重排→ALAC 解码→样本 FIFO；
//!   同时应答 timing（NTP）与 control（重传请求，回放原始 RTP 包）。
//! - [output]：样本 FIFO → 按采样时钟节拍的 rodio Source → 本机输出。

pub mod advertise;
pub mod audio_rx;
pub mod output;
pub mod rtsp_server;

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 接收会话共享状态（RTSP/audio/output 三方读写）。
pub struct ReceiverShared {
    /// 播放中（RECORD 后置位，FLUSH 清除）。
    pub playing: AtomicBool,
    /// 音量百分比（SET_PARAMETER volume dB 映射）。
    pub volume_percent: AtomicU32,
    /// 推流端地址（可读名称用 ip:port）。
    pub client_name: Mutex<String>,
    /// 会话死亡信号（TEARDOWN/连接断开/输出线程异常）。
    pub stop: AtomicBool,
    /// 解码样本 FIFO（i16 交织 44100Hz/2ch）。
    pub fifo: Mutex<std::collections::VecDeque<i16>>,
    /// 累计收包数。
    pub packets_received: AtomicU64,
}

impl ReceiverShared {
    fn new() -> Self {
        Self {
            playing: AtomicBool::new(false),
            volume_percent: AtomicU32::new(100),
            client_name: Mutex::new(String::new()),
            stop: AtomicBool::new(false),
            fifo: Mutex::new(std::collections::VecDeque::with_capacity(44_100 * 2)),
            packets_received: AtomicU64::new(0),
        }
    }

    /// FIFO 追加（接收端限幅防炸音；无界会被输出节拍自然消耗）。
    pub fn push_samples(&self, samples: &[i16]) {
        let mut fifo = self.fifo.lock().unwrap_or_else(|e| e.into_inner());
        // 上限 2s（176400 样本）：超限丢最旧（推流端时钟漂移兜底）
        let max_len = 44_100 * 2 * 2;
        let current_len = fifo.len();
        if current_len + samples.len() > max_len {
            let drop_count = (current_len + samples.len() - max_len).min(current_len);
            fifo.drain(..drop_count);
        }
        fifo.extend(samples.iter().copied());
    }

    /// FIFO 清空（FLUSH/重置）。
    pub fn clear_fifo(&self) {
        self.fifo.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// 接收端状态快照（字段名冻结，前端 camelCase）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatus {
    pub enabled: bool,
    pub rtsp_port: u16,
    /// 有推流端连入。
    pub connected: bool,
    pub client_name: String,
    pub playing: bool,
    pub volume_percent: u32,
    pub packets_received: u64,
}

/// AirPlay 接收端单例（状态挂 static Mutex，见 shared()）。
pub struct ReceiverCore;

struct Inner {
    enabled: bool,
    rtsp_port: u16,
    shared: Option<Arc<ReceiverShared>>,
    stop: Option<Arc<AtomicBool>>,
    /// mDNS 注册句柄（drop 即注销）。
    _advertise: Option<mdns_sd::ServiceInfo>,
}

impl ReceiverCore {
    fn shared() -> &'static Mutex<Inner> {
        static INNER: std::sync::OnceLock<Mutex<Inner>> = std::sync::OnceLock::new();
        INNER.get_or_init(|| {
            Mutex::new(Inner {
                enabled: false,
                rtsp_port: 0,
                shared: None,
                stop: None,
                _advertise: None,
            })
        })
    }

    /// 启用接收端：宣告 mDNS + 启动 RTSP 服务。重复启用先停旧会话。
    pub fn enable(instance_name: &str) -> Result<u16, String> {
        let mut inner = Self::shared().lock().unwrap_or_else(|e| e.into_inner());
        if inner.enabled {
            Self::shutdown_locked(&mut inner);
        }
        let (rtsp_port, stop, shared) = rtsp_server::spawn(instance_name)?;
        let info = advertise::register(instance_name, rtsp_port)?;
        inner.enabled = true;
        inner.rtsp_port = rtsp_port;
        inner.shared = Some(shared);
        inner.stop = Some(stop);
        inner._advertise = Some(info);
        eprintln!("[airplay_receiver] 已启用，RTSP 端口 {rtsp_port}");
        Ok(rtsp_port)
    }

    /// 停用接收端：停 RTSP/音频会话并注销 mDNS。
    pub fn disable() -> Result<(), String> {
        let mut inner = Self::shared().lock().unwrap_or_else(|e| e.into_inner());
        Self::shutdown_locked(&mut inner);
        Ok(())
    }

    fn shutdown_locked(inner: &mut Inner) {
        if let Some(stop) = inner.stop.take() {
            stop.store(true, Ordering::SeqCst);
        }
        if let Some(shared) = inner.shared.take() {
            shared.stop.store(true, Ordering::SeqCst);
        }
        inner._advertise = None;
        inner.enabled = false;
        inner.rtsp_port = 0;
    }

    /// 状态快照。
    pub fn status() -> ReceiverStatus {
        let mut inner = Self::shared().lock().unwrap_or_else(|e| e.into_inner());
        let (enabled, rtsp_port, shared) = (inner.enabled, inner.rtsp_port, inner.shared.take());
        inner.shared = shared.clone();
        match shared {
            Some(shared) => ReceiverStatus {
                enabled,
                rtsp_port,
                connected: !shared.client_name.lock().unwrap_or_else(|e| e.into_inner()).is_empty(),
                client_name: shared.client_name.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                playing: shared.playing.load(Ordering::Relaxed),
                volume_percent: shared.volume_percent.load(Ordering::Relaxed),
                packets_received: shared.packets_received.load(Ordering::Relaxed),
            },
            None => ReceiverStatus {
                enabled,
                rtsp_port,
                connected: false,
                client_name: String::new(),
                playing: false,
                volume_percent: 100,
                packets_received: 0,
            },
        }
    }
}
