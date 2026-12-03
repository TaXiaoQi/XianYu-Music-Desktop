//! UDP 音频接收：RTP 音频（ALAC 帧）→ 重排 → 解码 → FIFO；
//! timing（NTP 应答）与 control（重传请求 → 原包重发）旁路线程。
//!
//! 端口语义与推流端相反：RTSP SETUP 应答里宣告我们的 audio/control/timing
//! 端口，推流端（iPhone）从其临时端口向我们发流。

use super::ReceiverShared;
use crate::airplay::alac::{AlacDecodeConfig, AlacDecoder};
use std::collections::{BTreeMap, VecDeque};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 音频包重排窗口（BTreeMap 按 seq；乱序等待上限）。
const REORDER_WINDOW: u16 = 64;
/// 重传回放缓冲（原始 RTP 包）：512 包 ≈ 4.1s。
const REPLAY_PACKETS: usize = 512;

/// 接收会话的 UDP 三端口套接字（SETUP 时绑定）。
pub struct RxSockets {
    pub audio: UdpSocket,
    pub control: UdpSocket,
    pub timing: UdpSocket,
}

impl RxSockets {
    /// 绑定三个临时端口。
    pub fn bind() -> Result<Self, String> {
        let audio = UdpSocket::bind(("0.0.0.0", 0))
            .map_err(|e| format!("音频 UDP 绑定失败: {e}"))?;
        let control = UdpSocket::bind(("0.0.0.0", 0))
            .map_err(|e| format!("control UDP 绑定失败: {e}"))?;
        let timing = UdpSocket::bind(("0.0.0.0", 0))
            .map_err(|e| format!("timing UDP 绑定失败: {e}"))?;
        for socket in [&audio, &control, &timing] {
            socket
                .set_read_timeout(Some(Duration::from_millis(200)))
                .map_err(|e| format!("UDP 超时设置失败: {e}"))?;
        }
        Ok(Self {
            audio,
            control,
            timing,
        })
    }

    pub fn ports(&self) -> (u16, u16, u16) {
        (
            self.audio.local_addr().map(|a| a.port()).unwrap_or(0),
            self.control.local_addr().map(|a| a.port()).unwrap_or(0),
            self.timing.local_addr().map(|a| a.port()).unwrap_or(0),
        )
    }
}

/// 接收线程本地重放缓冲条目：完整原始 RTP 包（原样重发）。
struct ReplayPacket {
    seq: u16,
    raw: Vec<u8>,
}

/// 音频接收主循环（独立线程；TEARDOWN/stop 后退出）。
#[allow(clippy::too_many_arguments)]
pub fn run_audio_rx(
    sockets: RxSockets,
    config: AlacDecodeConfig,
    shared: Arc<ReceiverShared>,
    stop: Arc<AtomicBool>,
    output_join: std::thread::JoinHandle<()>,
) {
    let mut decoder = match AlacDecoder::new(&config) {
        Ok(decoder) => decoder,
        Err(error) => {
            eprintln!("[airplay_receiver] ALAC 解码器初始化失败: {error}");
            shared.stop.store(true, Ordering::SeqCst);
            return;
        }
    };

    let mut pending: BTreeMap<u16, Vec<u8>> = BTreeMap::new();
    let mut next_seq: Option<u16> = None;
    let mut replay: VecDeque<ReplayPacket> = VecDeque::with_capacity(REPLAY_PACKETS);
    let mut buf = [0u8; 2048];

    // timing 应答线程（SETUP 宣告的 timing 端口即本套接字）
    let timing_socket = sockets.timing;
    let _ = timing_socket.set_read_timeout(Some(Duration::from_millis(500)));
    let timing_stop = stop.clone();
    let timing_handle = std::thread::spawn(move || {
        let mut buf = [0u8; 160];
        while !timing_stop.load(Ordering::Relaxed) {
            match timing_socket.recv_from(&mut buf) {
                Ok((n, from)) if n >= 32 => {
                    // timing 请求：8B 头（0x80 0xD1 seq...）+ 4×8B NTP；
                    // 应答：头第二字节改 0xD2 + client_xmit/client_recv/server_recv/server_xmit
                    let mut resp = [0u8; 40];
                    resp[..8].copy_from_slice(&buf[..8]);
                    resp[1] = 0xD2;
                    resp[8..16].copy_from_slice(&buf[8..16]); // client xmit 原样
                    resp[16..24].copy_from_slice(&buf[8..16]); // client recv ≈ xmit
                    let now = ntp_now_bytes();
                    resp[24..32].copy_from_slice(&now); // server recv
                    resp[32..40].copy_from_slice(&now); // server xmit
                    let _ = timing_socket.send_to(&resp, from);
                }
                _ => continue,
            }
        }
    });

    // control（重传请求）线程（SETUP 宣告的 control 端口即本套接字）
    let control_socket = sockets.control;
    let _ = control_socket.set_read_timeout(Some(Duration::from_millis(500)));
    // 重放缓冲跨线程共享（音频线程写、control 线程读）
    let replay_shared = Arc::new(std::sync::Mutex::new(VecDeque::<ReplayPacket>::with_capacity(REPLAY_PACKETS)));
    let replay_for_control = replay_shared.clone();
    let control_stop = stop.clone();
    let control_peer = std::sync::Arc::new(std::sync::Mutex::new(None::<std::net::SocketAddr>));
    let control_peer_for_thread = control_peer.clone();
    let control_handle = std::thread::spawn(move || {
        let mut buf = [0u8; 64];
        while !control_stop.load(Ordering::Relaxed) {
            match control_socket.recv_from(&mut buf) {
                Ok((n, from)) if n >= 8 => {
                    if buf[0] == 0x80 && buf[1] == 0x55 {
                        *control_peer_for_thread.lock().unwrap_or_else(|e| e.into_inner()) = Some(from);
                        let first = u16::from_be_bytes([buf[4], buf[5]]);
                        let missing = u16::from_be_bytes([buf[6], buf[7]]).saturating_add(1);
                        let replay = replay_for_control.lock().unwrap_or_else(|e| e.into_inner());
                        for seq in first..first.saturating_add(missing.min(64)) {
                            if let Some(entry) = replay.iter().find(|entry| entry.seq == seq) {
                                let _ = control_socket.send_to(&entry.raw, from);
                            }
                        }
                    }
                }
                _ => continue,
            }
        }
    });

    // ---- 音频主循环 ----
    while !stop.load(Ordering::Relaxed) && !shared.stop.load(Ordering::Relaxed) {
        match sockets.audio.recv_from(&mut buf) {
            Ok((n, from)) if n >= 16 => {
                shared.packets_received.fetch_add(1, Ordering::Relaxed);
                *shared.client_name.lock().unwrap_or_else(|e| e.into_inner()) =
                    from.to_string();

                // RTP 头：0x80/0x81，payload type 0x60|marker；seq@2..4 rtptime@4..8
                let seq = u16::from_be_bytes([buf[2], buf[3]]);
                let payload = &buf[12..n];
                // ALAC 封装头 4B（0x01 + 3B 长度）在 RAOP v1 音频包内
                if payload.len() < 4 || payload[0] != 0x01 {
                    continue;
                }
                let alac_len = ((payload[1] as usize) << 16)
                    | ((payload[2] as usize) << 8)
                    | payload[3] as usize;
                let alac_frame = &payload[4..4 + alac_len.min(payload.len() - 4)];

                // 存入重放缓冲（完整原始包）
                {
                    let mut buffer = replay_shared.lock().unwrap_or_else(|e| e.into_inner());
                    if buffer.len() >= REPLAY_PACKETS {
                        buffer.pop_front();
                    }
                    buffer.push_back(ReplayPacket {
                        seq,
                        raw: buf[..n].to_vec(),
                    });
                }

                pending.insert(seq, alac_frame.to_vec());
                if next_seq.is_none() {
                    next_seq = Some(seq);
                }

                // 按 seq 连续解包
                while let Some(expected) = next_seq {
                    let Some(frame) = pending.remove(&expected) else {
                        // 缺口等待：窗口内先等（乱序），超过窗口跳过
                        let has_later = pending
                            .keys()
                            .next()
                            .is_some_and(|key| key.wrapping_sub(expected) < REORDER_WINDOW);
                        if has_later {
                            // 有后续包但期望包未到：视为永久丢包，跳过（静音洞由 FIFO 平滑）
                            if let Some(&smallest) = pending.keys().next() {
                                next_seq = Some(smallest);
                                continue;
                            }
                        }
                        break;
                    };
                    match decoder.decode_frame(&frame) {
                        Ok(samples) => shared.push_samples(&samples),
                        Err(error) => eprintln!("[airplay_receiver] 解码失败: {error}"),
                    }
                    next_seq = Some(expected.wrapping_add(1));
                }
            }
            Ok(_) => continue,
            Err(_) => continue, // 读超时（200ms 节拍循环）
        }
    }

    shared.playing.store(false, Ordering::Relaxed);
    shared.stop.store(true, Ordering::Relaxed);
    stop.store(true, Ordering::SeqCst);
    let _ = timing_handle.join();
    let _ = control_handle.join();
    let _ = output_join.join();
}

/// 当前 NTP 时间（1900 纪元 8 字节 BE）。
fn ntp_now_bytes() -> [u8; 8] {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs() + 2_208_988_800;
    let frac = ((now.subsec_nanos() as u64) << 32) / 1_000_000_000;
    let mut out = [0u8; 8];
    out[..4].copy_from_slice(&(secs as u32).to_be_bytes());
    out[4..].copy_from_slice(&(frac as u32).to_be_bytes());
    out
}

/// 从 SDP fmtp 解析 ALAC 解码配置（11 个数值，ALACSpecificConfig 字段序）。
pub fn parse_fmtp_config(fmtp: &str) -> Result<AlacDecodeConfig, String> {
    let values: Vec<&str> = fmtp.split_whitespace().collect();
    if values.len() < 11 {
        return Err(format!("SDP fmtp 字段不足: {fmtp:?}"));
    }
    let parse = |index: usize| -> Result<u32, String> {
        values[index]
            .parse()
            .map_err(|e| format!("SDP fmtp 字段 {index} 解析失败: {e}"))
    };
    Ok(AlacDecodeConfig {
        frame_length: parse(0)?,
        compatible_version: parse(1)? as u8,
        bit_depth: parse(2)? as u8,
        pb: parse(3)? as u8,
        mb: parse(4)? as u8,
        kb: parse(5)? as u8,
        channels: parse(6)? as u8,
        max_run: parse(7)? as u16,
        max_frame_bytes: parse(8)?,
        avg_bit_rate: parse(9)?,
        sample_rate: parse(10)?,
    })
}
