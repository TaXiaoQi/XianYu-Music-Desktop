//! RAOP (AirPlay v1) 客户端：RTSP 握手、RTP/时序 UDP、会话线程。
//!
//! 阻塞 socket + 专用线程的朴素实现（推流需要样本时钟节奏，避免异步运行时
//! 定时抖动）。协议常量与包格式镜像 shairport-sync 接收端实现。
//!
//! 流程：`RaopSession::perform`（OPTIONS→ANNOUNCE→SETUP→RECORD）→ 会话线程循环
//! （symphonia 解码（本地文件/远程直链）→ 44.1k/2ch/i16 → ALAC → RTP →
//! 按 352 帧/包实时推送），命令经 mpsc 处理（StartPlayback/Pause/Resume/Seek/SetVolume/Stop）。

use super::alac::{self, FRAMES_PER_PACKET};
use super::source::{PcmSource, SourceInput};
use super::{AirPlayDevice, SessionCommand, SessionShared};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// AirPlay v1 音频固定 44100Hz / 2ch / 16bit。
const AIRPLAY_RATE: u32 = 44_100;
const AIRPLAY_CHANNELS: usize = 2;
/// 每包时长（352 帧 @44100 ≈ 7.98ms）。
const PACKET_SECS: f64 = FRAMES_PER_PACKET as f64 / AIRPLAY_RATE as f64;
/// 推送节奏补偿量：接收端缓冲约 200ms，推送提前 120ms 起步。
const SEND_AHEAD: Duration = Duration::from_millis(120);
/// RTSP keep-alive 间隔：AirPort Express/HomePod 空闲超时约 20-30s，
/// 15s 一次 OPTIONS（shairport-sync 发送端同款，响应即活性证明）。
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
/// volume 参数下限（AirPlay 语义 -30..0 dB）。
const VOLUME_MIN_DB: f32 = -30.0;
/// 回放缓冲容量（包数）：512 ≈ 4.1s @7.98ms/包，重传请求窗口。
const REPLAY_PACKETS: usize = 512;
/// 单个重传请求封顶包数（防异常 count 值）。
const RETRANSMIT_MAX: u16 = 64;

// ---------------------------------------------------------------------------
// RTSP 响应
// ---------------------------------------------------------------------------

/// 一条 RTSP 响应：状态行 + 头 + 可选 body。
struct RtspResponse {
    status: u16,
    headers: Vec<(String, String)>,
}

impl RtspResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// 从 TCP 流读一条响应（按 \r\n\r\n 分界 + Content-Length）。
fn read_response(reader: &mut BufReader<TcpStream>) -> Result<RtspResponse, String> {
    let mut status_line = String::new();
    reader
        .read_line(&mut status_line)
        .map_err(|e| format!("RTSP 响应读取失败: {e}"))?;
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .ok_or_else(|| format!("RTSP 状态行异常: {status_line:?}"))?;

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|e| format!("RTSP 头读取失败: {e}"))?;
        if read == 0 {
            break;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            let value = value.trim();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = value.parse().unwrap_or(0);
            }
            headers.push((key.to_string(), value.to_string()));
        }
    }
    if content_length > 0 {
        let mut body = vec![0u8; content_length];
        reader
            .read_exact(&mut body)
            .map_err(|e| format!("RTSP body 读取失败: {e}"))?;
    }
    Ok(RtspResponse { status, headers })
}

fn expect_ok(response: &RtspResponse, what: &str) -> Result<(), String> {
    if (200..300).contains(&response.status) {
        Ok(())
    } else {
        Err(format!("{what} 失败: HTTP {status}", status = response.status))
    }
}

/// NTP 时间戳（1900 纪元）：秒与 2^32 分数。
fn ntp_now() -> (u32, u32) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = now.as_secs() + 2_208_988_800;
    let frac = ((now.subsec_nanos() as u64) << 32) / 1_000_000_000;
    (secs.min(u32::MAX as u64) as u32, frac as u32)
}

fn ntp_bytes(secs: u32, frac: u32) -> [u8; 8] {
    let mut out = [0u8; 8];
    out[..4].copy_from_slice(&secs.to_be_bytes());
    out[4..].copy_from_slice(&frac.to_be_bytes());
    out
}

/// 从 Transport 响应头解析端口参数（server_port / control_port / timing_port）。
fn parse_transport_port(transport: &str, key: &str) -> Option<u16> {
    for part in transport.split(';') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix(&format!("{key}=")) {
            return value.split('-').next()?.trim().parse().ok();
        }
    }
    None
}

// ---------------------------------------------------------------------------
// RAOP 会话
// ---------------------------------------------------------------------------

/// 回放缓冲条目：按原始 seq 重发所需的完整包语义。
#[derive(Clone)]
struct ReplayEntry {
    rtptime: u32,
    marker: bool,
    payload: Vec<u8>,
}

/// control 通道事件（接收端 → 发送端）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ControlEvent {
    /// 重传请求：`0x80 0x55 + first_seq(2B BE) + missing-1(2B BE)`，
    /// 需重发区间为 first..=first+count-1。
    Retransmit { first: u16, count: u16 },
    /// 接收端 sync 心跳（每秒）：`0x80 0xd4 + next_seq(2B) + next_rtptime(4B)`。
    Sync { seq: u16, rtptime: u32 },
    /// 短包/未知类型（忽略）。
    Ignored,
}

/// control 包解析（纯函数）。接收端检测到 seq 缺口后向我们 SETUP 宣告的
/// control 端口发重传请求（缺口检测在接收端，发送端只负责应答）。
fn parse_control_packet(data: &[u8]) -> ControlEvent {
    if data.len() >= 6 && data[1] & 0x7F == 0x55 {
        let first = u16::from_be_bytes([data[2], data[3]]);
        let missing_minus_1 = u16::from_be_bytes([data[4], data[5]]);
        let count = missing_minus_1.saturating_add(1).min(RETRANSMIT_MAX);
        return ControlEvent::Retransmit { first, count };
    }
    if data.len() >= 8 && data[1] & 0x7F == 0x54 {
        // sync 心跳：payload type 0x54（线上字节 0x80|0xD4）
        let seq = u16::from_be_bytes([data[2], data[3]]);
        let rtptime = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
        return ControlEvent::Sync { seq, rtptime };
    }
    ControlEvent::Ignored
}

/// RTP 音频包拼装（纯函数）：RTP 头 12B + ALAC 封装头 4B（0x01 + 3B 大端长度）
/// + ALAC 帧。发送与重传应答共用（重传按原始 seq/rtptime 重建）。
fn build_rtp_packet(seq: u16, rtptime: u32, marker: bool, alac_payload: &[u8]) -> Vec<u8> {
    let total = 12 + 4 + alac_payload.len();
    let mut packet = Vec::with_capacity(total);
    packet.push(0x80);
    packet.push(if marker { 0xE0 } else { 0x60 });
    packet.extend_from_slice(&seq.to_be_bytes());
    packet.extend_from_slice(&rtptime.to_be_bytes());
    packet.extend_from_slice(&[0, 0, 0, 0]); // SSRC
    packet.push(0x01);
    let len = alac_payload.len() as u32;
    packet.extend_from_slice(&len.to_be_bytes()[1..4]);
    packet.extend_from_slice(alac_payload);
    packet
}

/// 从回放缓冲收集重传区间内可重发的完整包（找不到的 seq 跳过——接收端
/// 缺口自愈，还会继续请求；flush 后清空属正常语义换代）。
fn collect_retransmit(
    replay: &std::collections::BTreeMap<u16, ReplayEntry>,
    first: u16,
    count: u16,
) -> Vec<(u16, Vec<u8>)> {
    let mut out = Vec::with_capacity(count as usize);
    for i in 0..count {
        let seq = first.wrapping_add(i);
        if let Some(entry) = replay.get(&seq) {
            let packet = build_rtp_packet(seq, entry.rtptime, entry.marker, &entry.payload);
            out.push((seq, packet));
        }
    }
    out
}

/// 已握手的 RAOP 会话（TCP 控制通道 + 三个本地 UDP socket）。
pub struct RaopSession {
    server_addr: SocketAddr,
    reader: BufReader<TcpStream>,
    tcp: TcpStream,
    server_audio_port: u16,
    server_timing_port: u16,
    pub audio_socket: UdpSocket,
    /// 控制/重传通道：接收端检测 seq 缺口后向该端口发重传请求（0x55），
    /// 每秒一次 sync 心跳（0xd4）。非阻塞轮询 + 回放缓冲应答。
    pub control_socket: UdpSocket,
    pub timing_socket: UdpSocket,
    /// 回放缓冲（seq → 原始包语义），重传应答数据源；record/flush 重锚定时清空。
    replay: std::collections::BTreeMap<u16, ReplayEntry>,
    cseq: u32,
    seq: u16,
    rtptime: u32,
    volume_db: f32,
    /// 最近一次成功 RTSP 往返时间（keep-alive 调度与断线判据）。
    last_rtsp_activity: Instant,
}

impl RaopSession {
    /// OPTIONS → ANNOUNCE → SETUP → RECORD（RECORD 由调用方在带 seq/rtptime 时发）。
    pub fn perform(ip: &str, port: u16) -> Result<Self, String> {
        let addr = (ip, port)
            .to_socket_addrs()
            .map_err(|e| e.to_string())?
            .find(|a| a.is_ipv4())
            .ok_or_else(|| format!("设备地址解析失败：{ip}:{port}"))?;
        let mut tcp = TcpStream::connect(addr).map_err(|e| format!("RTSP 连接失败: {e}"))?;
        tcp.set_read_timeout(Some(Duration::from_secs(5))).ok();
        tcp.set_write_timeout(Some(Duration::from_secs(5))).ok();
        let local_ip = tcp
            .local_addr()
            .map_err(|e| format!("本地地址获取失败: {e}"))?
            .ip()
            .to_string();

        // 本地 UDP 三件套：音频发送 / 控制 / 时序
        let audio_socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        let control_socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        let timing_socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        // control 通道非阻塞：会话线程在推流节拍内轮询（无独立监听线程）
        control_socket.set_nonblocking(true).ok();
        let control_port = control_socket.local_addr().map_err(|e| e.to_string())?.port();
        let timing_port = timing_socket.local_addr().map_err(|e| e.to_string())?.port();

        let mut reader = BufReader::new(tcp.try_clone().map_err(|e| e.to_string())?);
        let mut cseq = 1u32;

        // OPTIONS
        let response = send_request(
            &mut reader,
            &mut tcp,
            &mut cseq,
            "OPTIONS *",
            None,
            None,
            None,
        )?;
        expect_ok(&response, "OPTIONS")?;

        // ANNOUNCE（SDP：ALAC / 44100 / 2ch）
        let sdp = format!(
            "v=0\r\no=iTunes {} 0 IN IP4 {}\r\ns=iTunes\r\nc=IN IP4 {}\r\nt=0 0\r\nm=audio 0 RTP/AVP 96\r\na=rtpmap:96 AppleLossless\r\na=fmtp:96 352 0 16 40 10 14 2 255 0 0 {}\r\n",
            std::process::id(),
            local_ip,
            local_ip,
            AIRPLAY_RATE
        );
        let response = send_request(
            &mut reader,
            &mut tcp,
            &mut cseq,
            &format!("ANNOUNCE rtsp://{ip}:{port}/stream"),
            Some("application/sdp"),
            Some(sdp.as_bytes()),
            None,
        )?;
        expect_ok(&response, "ANNOUNCE")?;

        // SETUP：通告本地 control/timing 端口
        let transport = format!(
            "RTP/AVP/UDP;unicast;mode=record;control_port={control_port};timing_port={timing_port}"
        );
        let response = send_request(
            &mut reader,
            &mut tcp,
            &mut cseq,
            &format!("SETUP rtsp://{ip}:{port}/stream"),
            None,
            Some(transport.as_bytes()),
            Some(("Transport", transport.as_str())),
        )?;
        expect_ok(&response, "SETUP")?;
        if response.header("Session").is_none() {
            return Err("SETUP 未返回 Session".into());
        }
        let transport_response = response.header("Transport").unwrap_or_default();
        let server_audio_port = parse_transport_port(&transport_response, "server_port")
            .ok_or("SETUP 未返回 server_port")?;
        let server_timing_port =
            parse_transport_port(&transport_response, "timing_port").unwrap_or(0);

        Ok(Self {
            server_addr: addr,
            reader,
            tcp,
            server_audio_port,
            server_timing_port,
            audio_socket,
            control_socket,
            timing_socket,
            replay: std::collections::BTreeMap::new(),
            cseq,
            seq: 0,
            rtptime: 0,
            volume_db: -20.0,
            last_rtsp_activity: Instant::now(),
        })
    }

    fn request(
        &mut self,
        method_uri: &str,
        content_type: Option<&str>,
        body: Option<&[u8]>,
        extra_header: Option<(&str, &str)>,
    ) -> Result<RtspResponse, String> {
        let response = send_request(&mut self.reader, &mut self.tcp, &mut self.cseq, method_uri, content_type, body, extra_header)?;
        self.last_rtsp_activity = Instant::now();
        Ok(response)
    }

    /// RTSP keep-alive：间隔未到直接返回；到了发 `OPTIONS *`（无 body、
    /// 最轻量）并校验 2xx。失败即 TCP 通道异常信号（推流中由调用方处理）。
    fn keepalive(&mut self) -> Result<(), String> {
        if self.last_rtsp_activity.elapsed() < KEEPALIVE_INTERVAL {
            return Ok(());
        }
        let response = self.request("OPTIONS *", None, None, None)?;
        expect_ok(&response, "keep-alive OPTIONS")
    }

    /// RECORD：声明起始 seq/rtptime。
    pub fn record(&mut self, seq: u16, rtptime: u32) -> Result<(), String> {
        self.seq = seq;
        self.rtptime = rtptime;
        self.replay.clear(); // seq 语义换代，旧包不可按新 seq 应答
        let rtp_info = format!("seq={seq};rtptime={rtptime}");
        let response = self.request(
            &format!("RECORD rtsp://{}:{}/stream", self.server_addr.ip(), self.server_addr.port()),
            None,
            None,
            Some(("RTP-Info", rtp_info.as_str())),
        )?;
        expect_ok(&response, "RECORD")
    }

    /// SET_PARAMETER volume（AirPlay 语义 -30..0 dB）。
    pub fn set_volume_db(&mut self, db: f32) -> Result<(), String> {
        self.volume_db = db.clamp(-144.0, 0.0);
        let body = format!("volume: {:.6}\r\n", self.volume_db);
        let response = self.request(
            &format!("SET_PARAMETER rtsp://{}:{}/stream", self.server_addr.ip(), self.server_addr.port()),
            Some("text/parameters"),
            Some(body.as_bytes()),
            None,
        )?;
        expect_ok(&response, "SET_PARAMETER volume")
    }

    /// FLUSH：清接收端缓冲（暂停/seek 后重锚定时钟）。
    pub fn flush(&mut self, seq: u16, rtptime: u32) -> Result<(), String> {
        self.seq = seq;
        self.rtptime = rtptime;
        self.replay.clear(); // 接收端缓冲同步清空，缺口自愈，无需重发旧包
        let rtp_info = format!("seq={seq};rtptime={rtptime}");
        let response = self.request(
            &format!("FLUSH rtsp://{}:{}/stream", self.server_addr.ip(), self.server_addr.port()),
            None,
            None,
            Some(("RTP-Info", rtp_info.as_str())),
        )?;
        expect_ok(&response, "FLUSH")
    }

    /// TEARDOWN 并关闭 TCP。
    pub fn teardown(mut self) {
        let _ = self.request(
            &format!("TEARDOWN rtsp://{}:{}/stream", self.server_addr.ip(), self.server_addr.port()),
            None,
            None,
            None,
        );
        let _ = self.tcp.shutdown(std::net::Shutdown::Both);
    }

    /// 发送一个 RTP 音频包（payload = ALAC 帧封装），并写入回放缓冲。
    pub fn send_audio_packet(&mut self, alac_payload: &[u8], rtptime: u32, marker: bool) -> Result<(), String> {
        let seq = self.seq;
        let packet = build_rtp_packet(seq, rtptime, marker, alac_payload);
        self.seq = seq.wrapping_add(1);
        let target = SocketAddr::new(self.server_addr.ip(), self.server_audio_port);
        self.audio_socket
            .send_to(&packet, target)
            .map(|_| ())
            .map_err(|e| format!("RTP 音频包发送失败: {e}"))?;
        // 回放缓冲（重传应答数据源）：FIFO 封顶（BTreeMap 首键最旧）
        self.replay.insert(seq, ReplayEntry { rtptime, marker, payload: alac_payload.to_vec() });
        if self.replay.len() > REPLAY_PACKETS {
            if let Some(&oldest) = self.replay.keys().next() {
                self.replay.remove(&oldest);
            }
        }
        Ok(())
    }

    /// 轮询 control 通道（非阻塞，推流/暂停/空闲三处按节拍调用）：
    /// 重传请求按区间查回放缓冲重发（原始 seq/rtptime 重建，ALAC 逐帧
    /// 独立编码无编码器状态）；sync 心跳暂记日志级活性信号。
    /// 对端不发请求时零开销（WouldBlock，8ms 周期一次系统调用）。
    /// 重传请求/重发包数累加进 SessionShared（诊断面板展示）。
    pub(crate) fn poll_control(&mut self, shared: &SessionShared) {
        let mut buf = [0u8; 64];
        for _ in 0..8 {
            // socket 已在 perform 中设为非阻塞：无数据立即 WouldBlock
            match self.control_socket.recv_from(&mut buf) {
                Ok((n, _from)) => {
                    let n = n.min(buf.len());
                    match parse_control_packet(&buf[..n]) {
                        ControlEvent::Retransmit { first, count } => {
                            let target = SocketAddr::new(self.server_addr.ip(), self.server_audio_port);
                            let resends = collect_retransmit(&self.replay, first, count);
                            shared.retransmit_requests.fetch_add(1, Ordering::Relaxed);
                            shared
                                .retransmit_packets
                                .fetch_add(resends.len() as u64, Ordering::Relaxed);
                            if resends.len() < count as usize {
                                eprintln!(
                                    "[airplay] 重传请求 seq={first} count={count}：{} 包已超出回放窗口，跳过",
                                    count as usize - resends.len()
                                );
                            }
                            for (_seq, packet) in resends {
                                let _ = self.audio_socket.send_to(&packet, target);
                            }
                        }
                        ControlEvent::Sync { .. } => {}
                        ControlEvent::Ignored => {}
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(_) => break,
            }
        }
    }

    /// 启动 timing 协程：应答接收端 NTP 请求 + 每秒主动发一次同步请求。
    /// timing socket 克隆一份给线程（主会话不进 Arc，保持独占可变）。
    pub fn spawn_timing_loop(&self, stop: Arc<AtomicBool>) {
        let Ok(timing_socket) = self.timing_socket.try_clone() else {
            eprintln!("[airplay] timing socket 克隆失败，跳过时序同步");
            return;
        };
        let server_addr = self.server_addr;
        let server_timing_port = self.server_timing_port;
        std::thread::Builder::new()
            .name("airplay-timing".into())
            .spawn(move || {
                let mut last_probe = Instant::now() - Duration::from_secs(1);
                while !stop.load(Ordering::Acquire) {
                    // 接收端请求应答（0.8s 空转窗口内阻塞收包）
                    timing_socket.set_read_timeout(Some(Duration::from_millis(800))).ok();
                    let mut buffer = [0u8; 48];
                    match timing_socket.recv_from(&mut buffer) {
                        Ok((read, from)) if read >= 24 && buffer[1] & 0x7F == 0x52 => {
                            // 请求（type 0xd2）：回 0xd3，recv/send 换成本机时间戳
                            let (secs, frac) = ntp_now();
                            let mut reply = [0u8; 24];
                            reply[0] = 0x80;
                            reply[1] = 0xd3;
                            reply[2..4].copy_from_slice(&buffer[2..4]);
                            reply[4..12].copy_from_slice(&ntp_bytes(secs, frac)); // recv
                            reply[12..20].copy_from_slice(&ntp_bytes(secs, frac)); // send
                            let _ = timing_socket.send_to(&reply, from);
                        }
                        _ => {}
                    }
                    // 每秒主动同步一次（type 0xd2 请求）
                    if last_probe.elapsed() >= Duration::from_secs(1) {
                        last_probe = Instant::now();
                        let (secs, frac) = ntp_now();
                        let mut request = [0u8; 24];
                        request[0] = 0x80;
                        request[1] = 0xd2;
                        request[4..12].copy_from_slice(&ntp_bytes(secs, frac));
                        let target = SocketAddr::new(server_addr.ip(), server_timing_port);
                        let _ = timing_socket.send_to(&request, target);
                    }
                }
            })
            .ok();
    }
}

/// RTSP 请求发送：可选 Content-Type/body + 可选额外头。
fn send_request(
    reader: &mut BufReader<TcpStream>,
    tcp: &mut TcpStream,
    cseq: &mut u32,
    method_uri: &str,
    content_type: Option<&str>,
    body: Option<&[u8]>,
    extra_header: Option<(&str, &str)>,
) -> Result<RtspResponse, String> {
    let mut request = format!("{method_uri} RTSP/1.0\r\nCSeq: {cseq}\r\n");
    if let Some((name, value)) = extra_header {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = body {
        if let Some(content_type) = content_type {
            request.push_str(&format!("Content-Type: {content_type}\r\n"));
        }
        request.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    request.push_str("\r\n");
    tcp.write_all(request.as_bytes())
        .map_err(|e| format!("RTSP 请求发送失败: {e}"))?;
    if let Some(body) = body {
        tcp.write_all(body)
            .map_err(|e| format!("RTSP body 发送失败: {e}"))?;
    }
    *cseq += 1;
    read_response(reader)
}

// ---------------------------------------------------------------------------
// 会话线程
// ---------------------------------------------------------------------------

/// 握手最大尝试次数（含首次）。
const MAX_HANDSHAKE_ATTEMPTS: u32 = 3;
/// 断线恢复的进度回退补偿（s）：接收端缓冲约 200ms，避免恢复后重听一小段。
const RESUME_BACKOFF_SECS: f64 = 0.2;

/// 握手退避：1s / 2s / 4s（attempt 从 0 起，超出封顶）。
fn backoff(attempt: u32) -> Duration {
    Duration::from_millis(1000 << attempt.min(2))
}

/// 断线恢复起播位置：最后推送位置回退缓冲补偿，下限 0。
fn resume_start_secs(position_secs: f64) -> f64 {
    (position_secs - RESUME_BACKOFF_SECS).max(0.0)
}

/// 退避等待：期间 StartPlayback 可顶替待播曲目、Stop 即刻退出。
/// 返回 false 表示收到 Stop 或命令通道关闭（终结线程）。
fn backoff_wait(
    cmd_rx: &mpsc::Receiver<SessionCommand>,
    wait: Duration,
    pending: &mut Option<(crate::dlna::MediaPayload, f64, bool)>,
) -> bool {
    let deadline = Instant::now() + wait;
    while let Some(remain) = deadline.checked_duration_since(Instant::now()) {
        match cmd_rx.recv_timeout(remain.min(Duration::from_millis(100))) {
            Ok(SessionCommand::StartPlayback { media, start_secs }) => {
                *pending = Some((media, start_secs, true));
            }
            Ok(SessionCommand::Stop) => return false,
            Err(mpsc::RecvTimeoutError::Disconnected) => return false,
            Ok(_) | Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    true
}

/// 空闲保活等待：每秒醒来发一次 keep-alive——接收端空闲超时 20-30s，无保活
/// 会话会在静默中被接收端 teardown（今天会话死亡的主窗口）。
enum IdleWait {
    Next(crate::dlna::MediaPayload, f64),
    Stopped,
    Dead,
}

fn idle_wait(
    session: &mut RaopSession,
    cmd_rx: &mpsc::Receiver<SessionCommand>,
    shared: &Arc<SessionShared>,
) -> IdleWait {
    loop {
        match cmd_rx.recv_timeout(Duration::from_secs(1)) {
            Ok(SessionCommand::StartPlayback { media, start_secs }) => {
                return IdleWait::Next(media, start_secs);
            }
            Ok(SessionCommand::Stop) => return IdleWait::Stopped,
            Err(mpsc::RecvTimeoutError::Disconnected) => return IdleWait::Stopped,
            Ok(_) => continue,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                session.poll_control(shared);
                if session.keepalive().is_err() {
                    return IdleWait::Dead;
                }
            }
        }
    }
}

/// 会话线程主循环（supervisor）：握手（退避重试）→ 推流/空闲保活 →
/// 断线自动重连（携带当前曲目与恢复进度）→ 用户断开或重试耗尽时终结。
/// 首个命令：StartPlayback（其余在会话内处理）。Stop/退出即终结线程。
pub fn run_session(
    device: AirPlayDevice,
    cmd_rx: mpsc::Receiver<SessionCommand>,
    shared: Arc<SessionShared>,
) {
    let first = match cmd_rx.recv() {
        Ok(SessionCommand::StartPlayback { media, start_secs }) => Some((media, start_secs)),
        Ok(SessionCommand::Stop) | Err(_) => None,
        Ok(_) => continue_awaiting_start(&cmd_rx),
    };
    let Some((media, start_secs)) = first else {
        return;
    };

    // 跨重连状态：(载荷, 起播秒, 起播即播)；None = 空闲（仅保活）
    let mut pending: Option<(crate::dlna::MediaPayload, f64, bool)> = Some((media, start_secs, true));

    loop {
        // —— 握手（含首次连接）：退避重试，窗口期前端按 reconnecting 宽限 ——
        shared.reconnecting.store(true, Ordering::Release);
        let mut session = None;
        for attempt in 0..MAX_HANDSHAKE_ATTEMPTS {
            match RaopSession::perform(&device.ip, device.port) {
                Ok(s) => {
                    session = Some(s);
                    break;
                }
                Err(error) => {
                    eprintln!(
                        "[airplay] 握手失败（第 {}/{} 次）: {error}",
                        attempt + 1,
                        MAX_HANDSHAKE_ATTEMPTS
                    );
                    if !backoff_wait(&cmd_rx, backoff(attempt), &mut pending) {
                        shared.reconnecting.store(false, Ordering::Release);
                        return; // 用户断开或通道关闭
                    }
                }
            }
        }
        let Some(mut session) = session else {
            // 重试耗尽：会话死亡（get_state 报未连接，前端走既有重置路径）
            eprintln!("[airplay] 握手重试耗尽，会话终止");
            shared.reconnecting.store(false, Ordering::Release);
            shared.dead.store(true, Ordering::Release);
            return;
        };

        shared.connected.store(true, Ordering::Release);
        shared.reconnecting.store(false, Ordering::Release);
        let stop = Arc::new(AtomicBool::new(false));
        session.spawn_timing_loop(stop.clone());

        // —— 推流 / 空闲保活 循环 ——
        let connection_lost = loop {
            if let Some((media, resume_secs, start_playing)) = pending.take() {
                match push_media(
                    &mut session,
                    &cmd_rx,
                    &shared,
                    &media,
                    resume_secs,
                    start_playing,
                    &stop,
                ) {
                    PushOutcome::TrackEnded => {
                        shared.playing.store(false, Ordering::Release);
                    }
                    PushOutcome::Stopped => break false,
                    PushOutcome::ConnectionLost => {
                        // 恢复点 = 最后推送位置 − 0.2s；暂停态重连后保持暂停
                        let resume = resume_start_secs(shared.position_secs());
                        let was_playing = shared.playing.load(Ordering::Acquire);
                        pending = Some((media, resume, was_playing));
                        break true;
                    }
                }
            }
            match idle_wait(&mut session, &cmd_rx, &shared) {
                IdleWait::Next(media, secs) => pending = Some((media, secs, true)),
                IdleWait::Stopped => break false,
                IdleWait::Dead => break true,
            }
        };

        stop.store(true, Ordering::Release);
        shared.connected.store(false, Ordering::Release);
        shared.playing.store(false, Ordering::Release);
        session.teardown();

        if !connection_lost {
            return; // 用户主动断开：终结线程
        }
        // 断线：回到握手循环（pending 已带当前曲目/进度或为空=空闲重连）
    }
}

fn continue_awaiting_start(
    cmd_rx: &mpsc::Receiver<SessionCommand>,
) -> Option<(crate::dlna::MediaPayload, f64)> {
    loop {
        match cmd_rx.recv() {
            Ok(SessionCommand::StartPlayback { media, start_secs }) => {
                return Some((media, start_secs))
            }
            Ok(SessionCommand::Stop) | Err(_) => return None,
            Ok(_) => continue,
        }
    }
}

enum PushOutcome {
    TrackEnded,
    Stopped,
    /// 连接异常（keep-alive 失败 / RECORD 失败 / RTP 连续发送失败）：
    /// supervisor 携带当前曲目与进度自动重连。
    ConnectionLost,
}

/// 推流一首曲子直到耗尽、停止或连接异常。
/// 本地文件与远程直链统一经 symphonia 解码（PcmSource 输出已是
/// 44100Hz/2ch/i16 交织，与 ALAC 编码器输入对齐）。
/// 已知取舍：qmc/ncm 远程加密直链无法解码（跳过收尾，不崩溃）；
/// 远程流为全内存缓存（会话结束释放），越过流尾的前向 seek 会截断收尾。
#[allow(clippy::too_many_arguments)]
fn push_media(
    session: &mut RaopSession,
    cmd_rx: &mpsc::Receiver<SessionCommand>,
    shared: &Arc<SessionShared>,
    media: &crate::dlna::MediaPayload,
    start_secs: f64,
    start_playing: bool,
    stop: &Arc<AtomicBool>,
) -> PushOutcome {
    let input = match SourceInput::from_media(media) {
        Ok(input) => input,
        Err(error) => {
            eprintln!("[airplay] {error}");
            return PushOutcome::TrackEnded;
        }
    };
    let mut source = match PcmSource::open(&input) {
        Ok(source) => source,
        Err(error) => {
            eprintln!("[airplay] 解码源打开失败: {error}");
            return PushOutcome::TrackEnded;
        }
    };
    if start_secs > 0.0 && source.seek(start_secs).is_ok() {
        shared.position_samples.store(
            (start_secs * AIRPLAY_RATE as f64 * AIRPLAY_CHANNELS as f64) as u64,
            Ordering::Release,
        );
    } else {
        shared.position_samples.store(0, Ordering::Release);
    }

    // RECORD 起始：rtptime0 由 Core 层统一下发（多房间同起点对齐）；
    // RECORD 失败即连接异常
    let start_rtptime = shared.start_rtptime.load(Ordering::Relaxed);
    if session.record(0, start_rtptime).is_err() {
        eprintln!("[airplay] RECORD 失败，判定连接丢失");
        return PushOutcome::ConnectionLost;
    }
    session.set_volume_db(volume_db_for(shared)).ok();
    let mut playing = start_playing;
    shared.playing.store(playing, Ordering::Release);

    let mut marker = true;
    let mut send_anchor = Instant::now() + SEND_AHEAD;
    let mut pending_seek: Option<f64> = None;
    let mut consecutive_send_failures = 0u32;

    loop {
        // ---- control 通道轮询（重传应答，非阻塞零开销）+ keep-alive ----
        session.poll_control(shared);
        if let Err(error) = session.keepalive() {
            std::thread::sleep(Duration::from_millis(300));
            if session.keepalive().is_err() {
                eprintln!("[airplay] 推流中 keep-alive 连续失败: {error}");
                return PushOutcome::ConnectionLost;
            }
        }

        // ---- 命令轮询（非阻塞）----
        while let Ok(command) = cmd_rx.try_recv() {
            match command {
                SessionCommand::StartPlayback { .. } => return PushOutcome::TrackEnded, // 换曲
                SessionCommand::Stop => return PushOutcome::Stopped,
                SessionCommand::Pause => {
                    playing = false;
                    if session.flush(session.seq, session.rtptime).is_err() {
                        eprintln!("[airplay] 暂停 FLUSH 失败，判定连接丢失");
                        return PushOutcome::ConnectionLost;
                    }
                    shared.playing.store(false, Ordering::Release);
                }
                SessionCommand::Resume => {
                    playing = true;
                    send_anchor = Instant::now() + SEND_AHEAD;
                    marker = true;
                    shared.playing.store(true, Ordering::Release);
                }
                SessionCommand::Seek { secs } => {
                    pending_seek = Some(secs.max(0.0));
                }
                SessionCommand::SetVolume => {
                    session.set_volume_db(volume_db_for(shared)).ok();
                }
            }
        }
        if stop.load(Ordering::Acquire) {
            return PushOutcome::Stopped;
        }

        if let Some(secs) = pending_seek.take() {
            let seek_ok = source.seek(secs).is_ok();
            shared.position_samples.store(
                (secs * AIRPLAY_RATE as f64 * AIRPLAY_CHANNELS as f64) as u64,
                Ordering::Release,
            );
            session.flush(
                session.seq,
                start_rtptime.wrapping_add(
                    (shared.position_samples.load(Ordering::Acquire)
                        / AIRPLAY_CHANNELS as u64) as u32,
                ),
            )
            .ok();
            if seek_ok {
                send_anchor = Instant::now() + SEND_AHEAD;
                marker = true;
            }
            shared.playing.store(playing, Ordering::Release);
            continue;
        }

        if !playing {
            // 暂停态：空转等待（keep-alive / control 轮询 / timing / 命令响应保持）
            session.poll_control(shared);
            std::thread::sleep(Duration::from_millis(30));
            continue;
        }

        // ---- 读一包 44.1k/2ch/i16（EOF 时尾部补零维持节拍）----
        let mut pcm_i16 = vec![0i16; FRAMES_PER_PACKET as usize * AIRPLAY_CHANNELS];
        let read = source
            .read_frames(&mut pcm_i16, FRAMES_PER_PACKET as usize)
            .unwrap_or(0);
        let source_exhausted = read < FRAMES_PER_PACKET as usize || source.is_eof();

        // ---- ALAC 编码 + RTP 发送 ----
        match alac::encode_frame(&pcm_i16, FRAMES_PER_PACKET) {
            Ok(payload) => {
                match session.send_audio_packet(&payload, session.rtptime, marker) {
                    Ok(()) => consecutive_send_failures = 0,
                    Err(error) => {
                        consecutive_send_failures += 1;
                        // 连续 3 次 UDP 失败 = 网络栈异常信号（Wi-Fi 断开等）；
                        // 单包抖动静默容错
                        if consecutive_send_failures >= 3 {
                            eprintln!(
                                "[airplay] RTP 连续发送失败 x{consecutive_send_failures}: {error}"
                            );
                            return PushOutcome::ConnectionLost;
                        }
                    }
                }
                // RTP 时间戳按帧推进（每包一帧组），接收端据此对齐播放节拍
                session.rtptime = session.rtptime.wrapping_add(FRAMES_PER_PACKET);
                marker = false;
                shared
                    .position_samples
                    .fetch_add((FRAMES_PER_PACKET as usize * AIRPLAY_CHANNELS) as u64, Ordering::Release);
            }
            Err(error) => {
                eprintln!("[airplay] ALAC 编码失败: {error}");
            }
        }

        // ---- 节奏：按样本时钟推进 ----
        send_anchor += Duration::from_secs_f64(PACKET_SECS);
        let now = Instant::now();
        if send_anchor > now {
            std::thread::sleep(send_anchor - now);
        } else {
            // 落后过多：重新锚定，避免追帧风暴
            send_anchor = now;
        }

        if source_exhausted {
            return PushOutcome::TrackEnded;
        }
    }
}

/// 音量百分比 → AirPlay dB（100%→0dB，0%→-30dB）。
fn volume_db_for(shared: &Arc<SessionShared>) -> f32 {
    let percent = shared.volume_percent.load(Ordering::Relaxed) as f32;
    VOLUME_MIN_DB + (VOLUME_MIN_DB.abs()) * percent / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_sequence() {
        assert_eq!(backoff(0), Duration::from_secs(1));
        assert_eq!(backoff(1), Duration::from_secs(2));
        assert_eq!(backoff(2), Duration::from_secs(4));
        assert_eq!(backoff(3), Duration::from_secs(4), "超出封顶");
        assert_eq!(backoff(99), Duration::from_secs(4));
    }

    #[test]
    fn resume_start_secs_compensates_receiver_buffer() {
        assert!((resume_start_secs(100.0) - 99.8).abs() < 1e-9);
        assert_eq!(resume_start_secs(0.0), 0.0, "0 位置不回退为负");
        assert_eq!(resume_start_secs(0.1), 0.0, "<0.2s 位置钳制为 0");
        assert_eq!(resume_start_secs(0.19), 0.0);
    }
}

#[cfg(test)]
mod retransmit_tests {
    use super::*;

    #[test]
    fn parse_retransmit_request() {
        // 0x80 0x55 + first(2) + missing-1(2)：缺失 1 包（字段 0）→ count=1
        let pkt = [0x80u8, 0x55, 0x00, 0x0A, 0x00, 0x00];
        assert_eq!(
            parse_control_packet(&pkt),
            ControlEvent::Retransmit { first: 10, count: 1 }
        );
        // 缺失 5 包（字段 4）→ count=5
        let pkt = [0x80u8, 0x55, 0xFF, 0xF0, 0x00, 0x04];
        assert_eq!(
            parse_control_packet(&pkt),
            ControlEvent::Retransmit { first: 0xFFF0, count: 5 }
        );
        // 异常大值封顶 64
        let pkt = [0x80u8, 0x55, 0x00, 0x00, 0xFF, 0xFF];
        assert_eq!(
            parse_control_packet(&pkt),
            ControlEvent::Retransmit { first: 0, count: RETRANSMIT_MAX }
        );
    }

    #[test]
    fn parse_sync_and_garbage() {
        let pkt = [0x80u8, 0xD4, 0x00, 0x10, 0x00, 0x00, 0x27, 0x10];
        assert_eq!(
            parse_control_packet(&pkt),
            ControlEvent::Sync { seq: 16, rtptime: 10_000 }
        );
        // 短包
        assert_eq!(parse_control_packet(&[0x80, 0x55, 0x00]), ControlEvent::Ignored);
        // 未知类型
        assert_eq!(parse_control_packet(&[0x80u8, 0x99, 0, 0, 0, 0, 0, 0]), ControlEvent::Ignored);
        // 空包
        assert_eq!(parse_control_packet(&[]), ControlEvent::Ignored);
    }

    #[test]
    fn build_rtp_packet_layout() {
        let payload = [0xABu8, 0xCD];
        let packet = build_rtp_packet(0x1234, 0x5678_9ABC, true, &payload);
        assert_eq!(packet.len(), 12 + 4 + 2);
        assert_eq!(packet[0], 0x80);
        assert_eq!(packet[1], 0xE0, "marker 位置 1");
        assert_eq!(&packet[2..4], &[0x12, 0x34]);
        assert_eq!(&packet[4..8], &[0x56, 0x78, 0x9A, 0xBC]);
        assert_eq!(&packet[8..12], &[0, 0, 0, 0], "SSRC");
        assert_eq!(packet[12], 0x01, "ALAC 封装头");
        assert_eq!(&packet[13..16], &[0, 0, 2], "3B 大端长度");
        assert_eq!(&packet[16..], &[0xAB, 0xCD]);
        // marker=0
        let packet = build_rtp_packet(1, 1, false, &payload);
        assert_eq!(packet[1], 0x60);
    }

    #[test]
    fn collect_retransmit_range_and_skip() {
        let mut replay = std::collections::BTreeMap::new();
        for seq in 10u16..20 {
            let entry = ReplayEntry { rtptime: seq as u32 * 352, marker: false, payload: vec![seq as u8] };
            replay.insert(seq, entry);
        }
        // 区间 [12, 15] 全命中
        let got = collect_retransmit(&replay, 12, 4);
        assert_eq!(got.len(), 4);
        for (k, (seq, _)) in got.iter().enumerate() {
            assert_eq!(*seq, 12 + k as u16);
        }
        // 重发包按原始 seq/rtptime 重建
        assert_eq!(&got[0].1[2..4], &[0, 12]);
        assert_eq!(&got[0].1[4..8], &(12u32 * 352).to_be_bytes());
        // 越界 seq（未入缓冲）跳过不 panic
        let got = collect_retransmit(&replay, 25, 3);
        assert!(got.is_empty());
        // 区间跨界回绕
        let mut replay2 = std::collections::BTreeMap::new();
        for seq in [0xFFFEu16, 0xFFFF, 0] {
            replay2.insert(seq, ReplayEntry { rtptime: 1, marker: false, payload: vec![1] });
        }
        let got = collect_retransmit(&replay2, 0xFFFF, 2);
        assert_eq!(got.len(), 2);
    }
}
