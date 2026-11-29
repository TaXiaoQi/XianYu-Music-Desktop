//! RTP 音频包构造与 AirPlay v1 辅助通道（sync / timing / control）。
//!
//! 包格式对齐 AirPlay v1（参考 pulseaudio src/modules/raop/raop-client.c 的
//! 实测约定）：
//! - 音频包：12 字节 RTP 头（0x80 0x60|0xE0 + seq + rtptime + ssrc）+ ALAC 帧。
//! - sync 包：8 字节头（0x80 0xD4 + 0x0007 + 0）+ 12 字节载荷，发往接收端
//!   control 口；首包 header[0] |= 0x10。
//! - timing 包：32 字节（8 字节头 0x80 0xD3/0xD2 + 3 × NTP 时间戳），NTP 值
//!   大端；本端 timing 口收到请求（payload 0xD2）即回填本地时间（best-effort）。
//! - 控制口：接收端可能发 8 字节重传请求（payload 0xD5）——无重传缓冲，
//!   仅记录日志（best-effort）。

use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

/// NTP 1900 与 1970 的秒差。
const NTP_UNIX_EPOCH_DELTA: u64 = 0x83AA_7E80;
/// AirPlay 约定的缓冲延迟：88200 帧 = 2s @ 44100。
pub const SYNC_DELAY_FRAMES: u32 = 88200;

/// 当前时刻的 NTP 时间戳（64bit：高 32 秒 + 低 32 分数）。
pub fn ntp_now() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs() + NTP_UNIX_EPOCH_DELTA;
    let frac = ((now.subsec_micros() as u64) << 32) / 1_000_000;
    (secs << 32) | (frac & 0xFFFF_FFFF)
}

/// 构造 12 字节 RTP 音频包头。
///
/// - `seq`：RTP 序号（u16 自然回绕）
/// - `rtptime`：RTP 时间戳（采样数，u32 自然回绕）
/// - `ssrc`：随机源标识
/// - `first`：首包置 marker 位（0xE0），后续 0x60
pub fn build_audio_header(seq: u16, rtptime: u32, ssrc: u32, first: bool) -> [u8; 12] {
    let mut h = [0u8; 12];
    h[0] = 0x80; // RTP v2
    h[1] = if first { 0xE0 } else { 0x60 }; // marker | payload type 96
    h[2..4].copy_from_slice(&seq.to_be_bytes());
    h[4..8].copy_from_slice(&rtptime.to_be_bytes());
    h[8..12].copy_from_slice(&ssrc.to_be_bytes());
    h
}

/// 构造 20 字节 sync 同步包（发往接收端 control 口）。
///
/// 布局（对齐 pulseaudio raop-client）：
/// - [0..4]：0x80 0xD4 0x00 0x07（首包 [0] |= 0x10）
/// - [4..8]：BE u32（rtptime - 88200）
/// - [8..16]：BE u64 当前 NTP 时间
/// - [16..20]：BE u32 rtptime
pub fn build_sync_packet(rtptime: u32, first: bool) -> Vec<u8> {
    let mut p = vec![0u8; 20];
    p[0] = if first { 0x90 } else { 0x80 }; // first 置 0x10 flag
    p[1] = 0xD4; // marker | payload 0x54 (sync)
    p[2] = 0x00;
    p[3] = 0x07;
    let stamp = rtptime.wrapping_sub(SYNC_DELAY_FRAMES);
    p[4..8].copy_from_slice(&stamp.to_be_bytes());
    let ntp = ntp_now();
    p[8..16].copy_from_slice(&ntp.to_be_bytes());
    p[16..20].copy_from_slice(&rtptime.to_be_bytes());
    p
}

/// 构造 timing 应答包（32 字节）。
///
/// `request_payload`：收到的 32 字节请求载荷（offset 8..32 的 3 个 NTP 时间戳）。
/// 应答：origin = 请求的 origin（data[4..5]），receive = 收到时刻，transmit = 现在。
pub fn build_timing_reply(request: &[u8], received_at: u64) -> Vec<u8> {
    let mut p = vec![0u8; 32];
    p[0] = 0x80;
    p[1] = 0xD3; // marker | payload 0x53 (timing reply)
    p[2] = 0x00;
    p[3] = 0x07;
    // origin：复制请求的最后一个时间戳（offset 24..32 → 载荷 data[4..5]）
    if request.len() >= 32 {
        p[8..16].copy_from_slice(&request[24..32]);
    }
    // receive：收到请求的时刻
    p[16..24].copy_from_slice(&received_at.to_be_bytes());
    // transmit：当前时刻
    let now = ntp_now();
    p[24..32].copy_from_slice(&now.to_be_bytes());
    p
}

/// timing 口服务线程：阻塞收请求并回填本地时间（best-effort NTP 交换）。
///
/// `socket`：已绑定本地 timing 口的 UDP socket；`stop`：停机标志。
pub fn spawn_timing_server(socket: UdpSocket, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 64];
        socket
            .set_read_timeout(Some(std::time::Duration::from_millis(500)))
            .ok();
        while !stop.load(Ordering::Relaxed) {
            let (n, peer) = match socket.recv_from(&mut buf) {
                Ok(v) => v,
                Err(_) => continue, // 超时轮询停机标志
            };
            // 请求：32 字节，packet[0] = 0x80，payload = packet[1] ^ 0x80 = 0x52
            if n < 32 || buf[0] != 0x80 || (buf[1] & 0x7F) != 0x52 {
                continue;
            }
            let reply = build_timing_reply(&buf[..n], ntp_now());
            let _ = socket.send_to(&reply, peer);
        }
    });
}

/// 控制口监听线程：接收端同步请求 / 重传请求排水（best-effort，仅记录）。
pub fn spawn_control_listener(socket: UdpSocket, stop: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 64];
        socket
            .set_read_timeout(Some(std::time::Duration::from_millis(500)))
            .ok();
        while !stop.load(Ordering::Relaxed) {
            match socket.recv_from(&mut buf) {
                Ok((n, _peer)) => {
                    // 8 字节请求：payload = packet[1] ^ 0x80；0x55 = 重传请求
                    if n >= 8 && (buf[1] & 0x7F) == 0x55 {
                        eprintln!("[airplay] 收到重传请求（无重传缓冲，忽略）");
                    }
                }
                Err(_) => continue,
            }
        }
    });
}

/// 周期性 sync 包发送器：由泵线程按包计数调用。
pub struct SyncSender {
    socket: UdpSocket,
    target: SocketAddrV4,
    counter: u32,
    first: bool,
}

impl SyncSender {
    /// 每约 1 秒（44100 帧 ≈ 125 个音频包）发一次 sync。
    pub const INTERVAL_PACKETS: u32 = 125;

    pub fn new(socket: UdpSocket, server_ip: Ipv4Addr, server_control_port: u16) -> SyncSender {
        SyncSender {
            socket,
            target: SocketAddrV4::new(server_ip, server_control_port),
            counter: 0,
            first: true,
        }
    }

    /// 音频包计数推进；到间隔即发 sync（首包立即发）。
    pub fn tick(&mut self, rtptime: u32) {
        self.counter += 1;
        if self.first || self.counter >= Self::INTERVAL_PACKETS {
            let packet = build_sync_packet(rtptime, std::mem::take(&mut self.first));
            let _ = self.socket.send_to(&packet, self.target);
            self.counter = 0;
        }
    }
}
