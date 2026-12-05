//! 音频诊断快照：独占会话协商结果/环形缓冲水位与 AirPlay 会话统计。
//! 设置页诊断面板按秒轮询（get_audio_diagnostics 命令），只读零侵入：
//! 独占端在会话建立时写入共享槽、teardown 清空；AirPlay 端读会话共享计数。

use serde::Serialize;
use xianyu_core::error::CommandError;

/// Core Audio 独占会话诊断（无活动会话为 None）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExclusiveDiagnostics {
  pub device_name: String,
  /// 音源路径：pcm | dop（DSD DoP 直通）。
  pub feed_kind: &'static str,
  /// 协商出的物理格式编码。
  pub encoding: &'static str,
  pub sample_rate: u32,
  pub channels: u32,
  pub non_interleaved: bool,
  /// 环形缓冲总容量（字节）。
  pub ring_capacity_bytes: usize,
  /// 当前水位（字节）。
  pub ring_stored_bytes: usize,
  /// 水位百分比 0-100；会话已收尾（缓冲释放）为 None。
  pub ring_percent: Option<f64>,
}

/// AirPlay 发送端会话诊断（未连接为 None）。
#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AirPlayDiagnostics {
  pub device_name: Option<String>,
  pub device_id: Option<String>,
  pub connected: bool,
  /// 握手/断线重连窗口。
  pub reconnecting: bool,
  pub position_secs: f64,
  pub duration_secs: f64,
  pub volume_percent: u32,
  /// 累计重传请求数（接收端检测到缺口）。
  pub retransmit_requests: u64,
  /// 累计实际重发的 RTP 包数。
  pub retransmit_packets: u64,
}

#[derive(Clone, Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioDiagnostics {
  pub exclusive: Option<ExclusiveDiagnostics>,
  pub airplay: Option<AirPlayDiagnostics>,
}

/// 聚合快照（命令层调用）。
pub fn snapshot() -> AudioDiagnostics {
  AudioDiagnostics {
    // 独占会话诊断仅 macOS Core Audio 独占后端写入（output 模块 macos 门控）
    #[cfg(target_os = "macos")]
    exclusive: super::output::coreaudio_exclusive::diagnostics_snapshot(),
    #[cfg(not(target_os = "macos"))]
    exclusive: None,
    airplay: crate::airplay::AirPlayCore::diagnostics(),
  }
}

/// 设置页音频诊断面板轮询。
#[tauri::command]
pub async fn get_audio_diagnostics() -> Result<AudioDiagnostics, CommandError> {
  Ok(snapshot())
}
