//! RAOP (AirPlay v1) 客户端：RTSP 握手、RTP/时序 UDP、会话线程。
//!
//! 阻塞 socket + 专用线程的朴素实现（推流需要样本时钟节奏，避免异步运行时
//! 定时抖动）。协议常量与包格式镜像 shairport-sync 接收端实现。
//!
//! 流程：`RaopSession::perform`（OPTIONS→ANNOUNCE→SETUP→RECORD）→ 会话线程循环
//! （本地文件解码 → 重采样 44.1k/2ch → ALAC → RTP → 按 352 帧/包实时推送），
//! 命令经 mpsc 处理（StartPlayback/Pause/Resume/Seek/SetVolume/Stop）。

use super::alac;
use super::{AirPlayDevice, SessionCommand, SessionShared};
use rodio::Source; // try_seek / sample_rate / channels
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// 每包帧数（AirPlay v1 固定 352）。
const FRAMES_PER_PACKET: usize = 352;
/// AirPlay v1 音频固定 44100Hz / 2ch / 16bit。
const AIRPLAY_RATE: u32 = 44_100;
const AIRPLAY_CHANNELS: usize = 2;
/// 每包时长（352 帧 @44100 ≈ 7.98ms）。
const PACKET_SECS: f64 = FRAMES_PER_PACKET as f64 / AIRPLAY_RATE as f64;
/// 推送节奏补偿量：接收端缓冲约 200ms，推送提前 120ms 起步。
const SEND_AHEAD: Duration = Duration::from_millis(120);
/// volume 参数下限（AirPlay 语义 -30..0 dB）。
const VOLUME_MIN_DB: f32 = -30.0;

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

/// 已握手的 RAOP 会话（TCP 控制通道 + 三个本地 UDP socket）。
pub struct RaopSession {
    server_addr: SocketAddr,
    reader: BufReader<TcpStream>,
    tcp: TcpStream,
    session_id: String,
    server_audio_port: u16,
    server_control_port: u16,
    server_timing_port: u16,
    pub audio_socket: UdpSocket,
    pub control_socket: UdpSocket,
    pub timing_socket: UdpSocket,
    cseq: u32,
    seq: u16,
    rtptime: u32,
    volume_db: f32,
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
        let session_id = response
            .header("Session")
            .ok_or("SETUP 未返回 Session")?
            .split(';')
            .next()
            .unwrap_or_default()
            .to_string();
        let transport_response = response.header("Transport").unwrap_or_default();
        let server_audio_port = parse_transport_port(&transport_response, "server_port")
            .ok_or("SETUP 未返回 server_port")?;
        let server_control_port =
            parse_transport_port(&transport_response, "control_port").unwrap_or(0);
        let server_timing_port =
            parse_transport_port(&transport_response, "timing_port").unwrap_or(0);

        Ok(Self {
            server_addr: addr,
            reader,
            tcp,
            session_id,
            server_audio_port,
            server_control_port,
            server_timing_port,
            audio_socket,
            control_socket,
            timing_socket,
            cseq,
            seq: 0,
            rtptime: 0,
            volume_db: -20.0,
        })
    }

    fn request(
        &mut self,
        method_uri: &str,
        content_type: Option<&str>,
        body: Option<&[u8]>,
        extra_header: Option<(&str, &str)>,
    ) -> Result<RtspResponse, String> {
        send_request(&mut self.reader, &mut self.tcp, &mut self.cseq, method_uri, content_type, body, extra_header)
    }

    /// RECORD：声明起始 seq/rtptime。
    pub fn record(&mut self, seq: u16, rtptime: u32) -> Result<(), String> {
        self.seq = seq;
        self.rtptime = rtptime;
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

    /// 发送一个 RTP 音频包（payload = ALAC 帧封装）。
    pub fn send_audio_packet(&mut self, alac_payload: &[u8], rtptime: u32, marker: bool) -> Result<(), String> {
        // RTP 头 12B + ALAC 封装头 4B（0x01 + 3B 大端长度）+ ALAC 帧
        let total = 12 + 4 + alac_payload.len();
        let mut packet = Vec::with_capacity(total);
        packet.push(0x80);
        packet.push(if marker { 0xE0 } else { 0x60 });
        packet.extend_from_slice(&self.seq.to_be_bytes());
        packet.extend_from_slice(&rtptime.to_be_bytes());
        packet.extend_from_slice(&[0, 0, 0, 0]); // SSRC
        packet.push(0x01);
        let len = alac_payload.len() as u32;
        packet.extend_from_slice(&len.to_be_bytes()[1..4]);
        packet.extend_from_slice(alac_payload);

        self.seq = self.seq.wrapping_add(1);
        let target = SocketAddr::new(self.server_addr.ip(), self.server_audio_port);
        self.audio_socket
            .send_to(&packet, target)
            .map(|_| ())
            .map_err(|e| format!("RTP 音频包发送失败: {e}"))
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
// 线性重采样与声道下混
// ---------------------------------------------------------------------------

/// 任意源 → 44100Hz/2ch 的线性重采样 + 下混（推流专用，音质足够）。
/// `position` 只保留包内小数偏移：整数消耗在每包结束时扣掉。
struct AirplayResampler {
    src_rate: u32,
    channels: usize,
    /// 包内源帧小数偏移（0..1）。
    position: f64,
}

impl AirplayResampler {
    fn new(src_rate: u32, channels: usize) -> Self {
        Self {
            src_rate: src_rate.max(1),
            channels: channels.max(1),
            position: 0.0,
        }
    }

    /// 从交错源样本输出恰好 `frames` 帧 44.1k/2ch 交错样本。
    /// 返回本包消耗的源帧数（供下一包裁剪；本实现按整包读取，通常全部消耗）。
    fn push(
        &mut self,
        input: &[f32],
        input_frames: usize,
        output: &mut Vec<f32>,
        frames: usize,
    ) {
        let channels = self.channels;
        let ratio = self.src_rate as f64 / AIRPLAY_RATE as f64;
        let last_frame = input_frames.saturating_sub(1);
        for _ in 0..frames {
            let i = (self.position.floor() as usize).min(last_frame);
            let frac = (self.position - self.position.floor()) as f32;
            let base = i * channels;
            let next = ((i + 1).min(last_frame)) * channels;
            // 声道不足 2 时第二路取第一路（get 兜底）
            for c in 0..2 {
                let cur = input.get(base + c).copied().unwrap_or(0.0);
                let nxt = input.get(next + c).copied().unwrap_or(cur);
                output.push(cur + (nxt - cur) * frac);
            }
            self.position += ratio;
        }
    }
}

// ---------------------------------------------------------------------------
// 会话线程
// ---------------------------------------------------------------------------

/// 会话线程主循环：握手 → 等待/消费命令 → 推流。
pub fn run_session(device: AirPlayDevice, cmd_rx: mpsc::Receiver<SessionCommand>, shared: Arc<SessionShared>) {
    let stop = Arc::new(AtomicBool::new(false));
    // 首个命令：StartPlayback（其余在会话内处理）。Stop/退出即终结线程。
    let first = match cmd_rx.recv() {
        Ok(SessionCommand::StartPlayback { media, start_secs }) => Some((media, start_secs)),
        Ok(SessionCommand::Stop) | Err(_) => None,
        Ok(_) => continue_awaiting_start(&cmd_rx),
    };
    let Some((media, start_secs)) = first else {
        return;
    };

    // 握手
    let mut session = match RaopSession::perform(&device.ip, device.port) {
        Ok(session) => session,
        Err(error) => {
            eprintln!("[airplay] 握手失败: {error}");
            return;
        }
    };
    shared.connected.store(true, Ordering::Release);
    session.spawn_timing_loop(stop.clone());

    // 会话主循环：逐曲推流
    let mut current = Some((media, start_secs));
    loop {
        let Some((media, start_secs)) = current.take() else {
            break;
        };
        let ended = push_media(&mut session, &cmd_rx, &shared, &media, start_secs, &stop);
        match ended {
            PushOutcome::TrackEnded => {
                shared.playing.store(false, Ordering::Release);
                // 等待下一曲（StartPlayback）或 Stop
                match cmd_rx.recv() {
                    Ok(SessionCommand::StartPlayback { media, start_secs }) => {
                        current = Some((media, start_secs));
                    }
                    Ok(SessionCommand::Stop) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
            PushOutcome::Stopped => break,
        }
    }

    stop.store(true, Ordering::Release);
    shared.connected.store(false, Ordering::Release);
    shared.playing.store(false, Ordering::Release);
    session.teardown();
}

fn continue_awaiting_start(cmd_rx: &mpsc::Receiver<SessionCommand>) -> Option<(crate::dlna::MediaPayload, f64)> {
    loop {
        match cmd_rx.recv() {
            Ok(SessionCommand::StartPlayback { media, start_secs }) => return Some((media, start_secs)),
            Ok(SessionCommand::Stop) | Err(_) => return None,
            Ok(_) => continue,
        }
    }
}

enum PushOutcome {
    TrackEnded,
    Stopped,
}

/// 推流一首曲子直到耗尽或收到停止类命令。
fn push_media(
    session: &mut RaopSession,
    cmd_rx: &mpsc::Receiver<SessionCommand>,
    shared: &Arc<SessionShared>,
    media: &crate::dlna::MediaPayload,
    start_secs: f64,
    stop: &Arc<AtomicBool>,
) -> PushOutcome {
    let crate::dlna::MediaPayload::LocalFile { path } = media else {
        // 远程直链不支持推流（需先下载），上抛错误并结束该曲
        eprintln!("[airplay] 远程媒体不支持推流，跳过");
        return PushOutcome::TrackEnded;
    };

    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) => {
            eprintln!("[airplay] 打开本地文件失败 {path}: {error}");
            return PushOutcome::TrackEnded;
        }
    };
    let reader = std::io::BufReader::new(file);
    let mut decoder = match rodio::Decoder::new(reader) {
        Ok(decoder) => decoder,
        Err(error) => {
            eprintln!("[airplay] 解码器打开失败 {path}: {error}");
            return PushOutcome::TrackEnded;
        }
    };
    if start_secs > 0.0 && decoder.try_seek(std::time::Duration::from_secs_f64(start_secs)).is_err() {
        eprintln!("[airplay] seek 到 {start_secs}s 失败，从头播放");
    }

    let src_rate = rodio::Source::sample_rate(&decoder).max(1);
    let src_channels = rodio::Source::channels(&decoder).max(1) as usize;
    let mut resampler = AirplayResampler::new(src_rate, src_channels);

    // RECORD 起始（seq=0, rtptime 任意）+ 初始音量
    session.record(0, session.rtptime).ok();
    session.set_volume_db(volume_db_for(shared)).ok();

    let mut marker = true;
    let mut send_anchor = Instant::now() + SEND_AHEAD;
    let mut playing = true;
    let mut pending_seek: Option<f64> = None;

    loop {
        // ---- 命令轮询（非阻塞）----
        while let Ok(command) = cmd_rx.try_recv() {
            match command {
                SessionCommand::StartPlayback { .. } => return PushOutcome::TrackEnded, // 换曲
                SessionCommand::Stop => return PushOutcome::Stopped,
                SessionCommand::Pause => {
                    playing = false;
                    session.flush(session.seq, session.rtptime).ok();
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
                SessionCommand::SetVolume { percent: _ } => {
                    session.set_volume_db(volume_db_for(shared)).ok();
                }
            }
        }
        if stop.load(Ordering::Acquire) {
            return PushOutcome::Stopped;
        }

        if let Some(secs) = pending_seek.take() {
            let seek_ok = decoder.try_seek(std::time::Duration::from_secs_f64(secs)).is_ok();
            resampler = AirplayResampler::new(src_rate, src_channels);
            shared.position_samples.store(
                (secs * AIRPLAY_RATE as f64 * AIRPLAY_CHANNELS as f64) as u64,
                Ordering::Release,
            );
            session.flush(session.seq, shared.position_samples.load(Ordering::Acquire) as u32).ok();
            if seek_ok {
                send_anchor = Instant::now() + SEND_AHEAD;
                marker = true;
            }
            shared.playing.store(playing, Ordering::Release);
            continue;
        }

        if !playing {
            // 暂停态：空转等待（保持 timing/命令响应）
            std::thread::sleep(Duration::from_millis(30));
            continue;
        }

        // ---- 读一包源数据 ----
        let source_frames_needed = ((FRAMES_PER_PACKET as f64) * src_rate as f64 / AIRPLAY_RATE as f64).ceil() as usize + 2;
        let mut source_samples: Vec<f32> = Vec::with_capacity(source_frames_needed * src_channels);
        let mut source_frames = 0usize;
        for _ in 0..source_frames_needed {
            match decoder.next() {
                Some(sample) => {
                    source_samples.push(sample);
                    if source_samples.len() % src_channels == 0 {
                        source_frames += 1;
                    }
                }
                None => break,
            }
        }

        let source_exhausted = source_frames < source_frames_needed;
        let mut airplay_samples: Vec<f32> = Vec::with_capacity(FRAMES_PER_PACKET * AIRPLAY_CHANNELS);
        resampler.push(&source_samples, source_frames, &mut airplay_samples, FRAMES_PER_PACKET);

        // f32 → i16 交错
        let mut pcm_i16 = vec![0i16; FRAMES_PER_PACKET * AIRPLAY_CHANNELS];
        for (index, sample) in airplay_samples.iter().take(pcm_i16.len()).enumerate() {
            pcm_i16[index] = (sample.clamp(-1.0, 1.0) * 32767.0) as i16;
        }

        // ---- ALAC 编码 + RTP 发送 ----
        match alac::encode_frame(&pcm_i16, FRAMES_PER_PACKET as u32) {
            Ok(payload) => {
                session.send_audio_packet(&payload, session.rtptime, marker).ok();
                marker = false;
                shared
                    .position_samples
                    .fetch_add((FRAMES_PER_PACKET * AIRPLAY_CHANNELS) as u64, Ordering::Release);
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
