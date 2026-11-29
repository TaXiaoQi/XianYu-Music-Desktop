//! RAOP (AirPlay v1) RTSP 客户端与会话泵线程。
//!
//! 握手流程：OPTIONS → ANNOUNCE(SDP) → SETUP(UDP transport，带本端
//! control/timing 口) → RECORD。运行期经同一 TCP 连接发送 SET_PARAMETER
//! (volume) / FLUSH / TEARDOWN。
//!
//! 泵线程：媒体源（source.rs）→ ALAC 编码（alac.rs）→ RTP 推流（rtp.rs），
//! wall-clock 节拍：先预填约 220ms，再按已发送样本数对齐 Instant 推进，
//! 滞后即追帧、超前即 sleep。timing/control 口为 best-effort 辅助通道。

use super::alac::{AlacEncoder, FRAMES_PER_PACKET};
use super::rtp::{self, SyncSender};
use super::source::{PcmSource, SourceInput};
use super::{AirPlayDevice, HandshakeSignal, PumpCommand, SessionShared};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddrV4, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

const SAMPLE_RATE: u32 = 44100;
/// 起步预填帧数（约 220ms）。
const LEAD_FRAMES: u64 = (SAMPLE_RATE as f64 * 0.220) as u64;
/// EOF 后补发静音收尾时长（帧）。
const EOF_DRAIN_FRAMES: u64 = SAMPLE_RATE as u64 / 4;
const USER_AGENT: &str = "XianYuMusic/2.0";
const CMD_POLL: Duration = Duration::from_millis(200);

/// 一条已建立的 RAOP 会话。
pub struct RaopSession {
    pub stream: TcpStream,
    /// 本端控制口（发 sync、收重传请求）。
    pub control_sock: UdpSocket,
    /// 本端 timing 口（收 NTP 请求回填）。
    pub timing_sock: UdpSocket,
    pub local_ip: Ipv4Addr,
    pub server_ip: Ipv4Addr,
    pub server_port: u16,
    pub server_control_port: u16,
    pub server_timing_port: u16,
    pub session_id: String,
    /// RTSP 请求序号（握手期间递增，泵线程续用）。
    pub cseq: u32,
    /// 会话起始 RTP 参数（RECORD 声明，推流从这里开始）。
    pub start_seq: u16,
    pub start_rtptime: u32,
    pub ssrc: u32,
}

/// RTSP 响应。
struct RtspResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: String,
}

impl RtspResponse {
    fn header(&self, key: &str) -> Option<&str> {
        self.headers.get(&key.to_ascii_lowercase()).map(|s| s.as_str())
    }
}

fn random_u32() -> u32 {
    // uuid 已是依赖；取 v4 前 32 位做随机数（避免引新依赖）
    let bytes = *uuid::Uuid::new_v4().as_bytes();
    u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

/// 建立 RTSP 会话（阻塞）：OPTIONS → ANNOUNCE → SETUP → RECORD。
pub fn setup(device: &AirPlayDevice) -> Result<RaopSession, String> {
    let server_ip: Ipv4Addr = device
        .ip
        .parse()
        .map_err(|_| format!("设备 IP 无效: {}", device.ip))?;
    let host_label = device.ip.clone();
    let stream = TcpStream::connect((server_ip, device.port)).map_err(|e| {
        format!(
            "RTSP TCP 连接失败 ({host}:{port}): {e}",
            host = host_label,
            port = device.port
        )
    })?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(10))).ok();

    // 本端 UDP 控制口 / timing 口（临时端口），SETUP 时告知接收端
    let control_sock =
        UdpSocket::bind("0.0.0.0:0").map_err(|e| format!("绑定本地控制口失败: {e}"))?;
    let timing_sock =
        UdpSocket::bind("0.0.0.0:0").map_err(|e| format!("绑定本地 timing 口失败: {e}"))?;
    let local_control_port = control_sock
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let local_timing_port = timing_sock
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    // 经 UDP connect 探测本端出口 IP（发给同一设备的路由）
    let probe = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    let local_ip: Ipv4Addr = probe
        .connect(SocketAddrV4::new(server_ip, device.port))
        .ok()
        .and_then(|_| probe.local_addr().ok())
        .and_then(|addr| match addr.ip() {
            IpAddr::V4(v4) => Some(v4),
            _ => None,
        })
        .unwrap_or(Ipv4Addr::UNSPECIFIED);

    let session_id = format!("{}", random_u32() % 1_000_000_000);
    let start_seq = (random_u32() & 0xFFFF) as u16;
    let start_rtptime = random_u32();
    let ssrc = random_u32();

    let mut session = RaopSession {
        stream,
        control_sock,
        timing_sock,
        local_ip,
        server_ip,
        server_port: device.port,
        server_control_port: 0,
        server_timing_port: 0,
        session_id: session_id.clone(),
        cseq: 0,
        start_seq,
        start_rtptime,
        ssrc,
    };

    let url = format!(
        "rtsp://{host}:{port}/{sid}",
        host = device.ip,
        port = device.port,
        sid = session_id
    );

    // OPTIONS：探活 + 拿 Public 能力列表
    let resp = rtsp_call(&mut session, "OPTIONS", "*", None, None, "", None)?;
    if resp.status != 200 {
        return Err(format!("OPTIONS 失败: RTSP {}", resp.status));
    }

    // ANNOUNCE：SDP 描述本端发送能力（et=0 无加密，纯音频）
    let sdp = format!(
        "v=0\r\n\
         o=iTunes {sid} 0 IN IP4 {local}\r\n\
         s=XianYu Music\r\n\
         c=IN IP4 {remote}\r\n\
         t=0 0\r\n\
         m=audio 0 RTP/AVP 96\r\n\
         a=rtpmap:96 AppleLossless/44100/2\r\n\
         a=fmtp:96 352 0 16 40 10 14 2 255 0 0 44100\r\n",
        sid = session_id,
        local = session.local_ip,
        remote = server_ip,
    );
    let resp = rtsp_call(&mut session, "ANNOUNCE", &url, None, Some("application/sdp"), &sdp, None)?;
    if resp.status != 200 {
        return Err(format!("ANNOUNCE 失败: RTSP {}", resp.status));
    }

    // SETUP：声明本端 control/timing 口，解析接收端三端口
    let transport = format!(
        "RTP/AVP/UDP;unicast;interleaved=0-1;mode=record;control_port={c};timing_port={t}",
        c = local_control_port,
        t = local_timing_port,
    );
    let resp = rtsp_call(&mut session, "SETUP", &url, Some(&transport), None, "", None)?;
    if resp.status != 200 {
        return Err(format!("SETUP 失败: RTSP {}", resp.status));
    }
    let transport_resp = resp.header("transport").unwrap_or("");
    session.server_port = parse_transport_field(transport_resp, "server_port")
        .ok_or_else(|| "SETUP 响应缺少 server_port".to_string())?;
    session.server_control_port =
        parse_transport_field(transport_resp, "control_port").unwrap_or(0);
    session.server_timing_port = parse_transport_field(transport_resp, "timing_port").unwrap_or(0);

    // RECORD：正式起流声明（接收端可能回 Audio-Jack-Status）
    let resp = rtsp_call(
        &mut session,
        "RECORD",
        &url,
        None,
        None,
        "",
        Some(&format!(
            "seq={};rtptime={}",
            session.start_seq, session.start_rtptime
        )),
    )?;
    if resp.status != 200 {
        return Err(format!("RECORD 失败: RTSP {}", resp.status));
    }

    eprintln!(
        "[airplay] RTSP 会话就绪: dev={name} sid={sid} server={port}/{cp}/{tp}",
        name = device.name,
        sid = session_id,
        port = session.server_port,
        cp = session.server_control_port,
        tp = session.server_timing_port,
    );
    Ok(session)
}

/// 发送一条 RTSP 请求并读取响应（返回响应与 Session 头）。
#[allow(clippy::too_many_arguments)]
fn rtsp_call(
    session: &mut RaopSession,
    method: &str,
    uri: &str,
    transport: Option<&str>,
    content_type: Option<&str>,
    body: &str,
    rtp_info: Option<&str>,
) -> Result<(RtspResponse, Option<String>), String> {
    session.cseq += 1;
    let mut req = format!(
        "{method} {uri} RTSP/1.0\r\n\
         CSeq: {cseq}\r\n\
         User-Agent: {ua}\r\n\
         Client-IP: {ip}\r\n",
        method = method,
        uri = uri,
        cseq = session.cseq,
        ua = USER_AGENT,
        ip = session.local_ip,
    );
    if let Some(t) = transport {
        req.push_str(&format!("Transport: {t}\r\n"));
    }
    if let Some(ri) = rtp_info {
        req.push_str(&format!("RTP-Info: {ri}\r\n"));
    }
    if let Some(ct) = content_type {
        req.push_str(&format!("Content-Type: {ct}\r\n"));
    }
    if !body.is_empty() {
        req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    req.push_str("\r\n");
    req.push_str(body);

    session
        .stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("RTSP {method} 发送失败: {e}"))?;
    let resp = read_rtsp_response(&mut session.stream)?;
    let session_header = resp.header("session").map(|s| s.to_string());
    Ok((resp, session_header))
}

/// 从流里读一条 RTSP 响应（头 + Content-Length 体）。
fn read_rtsp_response(stream: &mut TcpStream) -> Result<RtspResponse, String> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 512];
    // 读完头部（\r\n\r\n 分界）
    let head_end = loop {
        if let Some(pos) = find_head_end(&buf) {
            break pos;
        }
        let n = stream
            .read(&mut chunk)
            .map_err(|e| format!("RTSP 响应读取失败: {e}"))?;
        if n == 0 {
            return Err("RTSP 连接被接收端关闭".to_string());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > 64 * 1024 {
            return Err("RTSP 响应头过大".to_string());
        }
    };

    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let status_line = lines.next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("RTSP 状态行异常: {status_line}"))?;

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    // 读 body
    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut body_bytes = buf[head_end + 4..].to_vec();
    while body_bytes.len() < content_length {
        let n = stream
            .read(&mut chunk)
            .map_err(|e| format!("RTSP 响应体读取失败: {e}"))?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&chunk[..n]);
    }
    body_bytes.truncate(content_length);
    let body = String::from_utf8_lossy(&body_bytes).to_string();

    Ok(RtspResponse {
        status,
        headers,
        body,
    })
}

fn find_head_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

/// 解析 Transport 头里的字段值（如 server_port=6000）。
fn parse_transport_field(transport: &str, field: &str) -> Option<u16> {
    transport
        .split(';')
        .find_map(|part| {
            let (k, v) = part.trim().split_once('=')?;
            if k.trim().eq_ignore_ascii_case(field) {
                v.trim().parse::<u16>().ok()
            } else {
                None
            }
        })
}

/// 音量百分比（0-100）→ AirPlay dB（-30..0；0% 视为静音 -144）。
fn volume_db(percent: u8) -> f32 {
    if percent == 0 {
        -144.0
    } else {
        (20.0 * (percent as f32 / 100.0).log10()).clamp(-30.0, 0.0)
    }
}

/// 泵线程主循环：握手 → 状态机（Idle / Streaming / Paused）。
pub fn pump_main(
    device: AirPlayDevice,
    shared: Arc<SessionShared>,
    signal: Arc<HandshakeSignal>,
    cmd_rx: mpsc::Receiver<PumpCommand>,
) {
    let mut session = match setup(&device) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[airplay] 会话建立失败: {e}");
            *signal.err.lock().unwrap() = Some(e);
            return;
        }
    };
    signal.ok.store(true, Ordering::Relaxed);
    shared.connected.store(true, Ordering::Relaxed);

    let stop_flags = Arc::new(AtomicBool::new(false));
    let timing_sock = session.timing_sock.try_clone().expect("clone timing sock");
    let control_sock = session
        .control_sock
        .try_clone()
        .expect("clone control sock");
    rtp::spawn_timing_server(timing_sock, stop_flags.clone());
    rtp::spawn_control_listener(control_sock, stop_flags.clone());

    let url = format!(
        "rtsp://{host}:{port}/{sid}",
        host = device.ip,
        port = device.port,
        sid = session.session_id
    );
    let mut pump = Pump {
        session,
        shared,
        url,
        state: State::Idle,
        source: None,
        alac: None,
        audio_sock: None,
        sync: None,
        seq: 0,
        rtptime: 0,
        sent_frames: 0,
        wall_start: None,
        first_packet: true,
        eof_at: None,
        duration_frames: 0,
        title: String::new(),
        artist: String::new(),
    };

    let exit_reason = pump.run(cmd_rx);

    // 收尾：TEARDOWN + 停辅助线程
    let _ = pump.send_rtsp("TEARDOWN", None, "", None);
    stop_flags.store(true, Ordering::Relaxed);
    pump.shared.connected.store(false, Ordering::Relaxed);
    pump.shared.playing.store(false, Ordering::Relaxed);
    eprintln!("[airplay] 会话结束: {exit_reason:?}");
}

#[derive(Debug, PartialEq)]
enum ExitReason {
    ChannelClosed,
}

#[derive(Debug, PartialEq)]
enum State {
    /// 已连接无媒体 / 播放结束。
    Idle,
    Streaming,
    /// FLUSH 后挂起（会话保持）。
    Paused,
}

#[derive(Debug, PartialEq)]
enum Flow {
    Continue,
}

struct Pump {
    session: RaopSession,
    shared: Arc<SessionShared>,
    url: String,
    state: State,
    source: Option<PcmSource>,
    alac: Option<AlacEncoder>,
    audio_sock: Option<UdpSocket>,
    sync: Option<SyncSender>,
    seq: u16,
    rtptime: u32,
    sent_frames: u64,
    wall_start: Option<Instant>,
    first_packet: bool,
    /// EOF 时刻的 sent_frames（用于静音收尾）。
    eof_at: Option<u64>,
    title: String,
    artist: String,
}

impl Pump {
    fn run(&mut self, cmd_rx: mpsc::Receiver<PumpCommand>) -> ExitReason {
        loop {
            // 命令处理（非阻塞轮询；Idle 态阻塞等待）
            if self.state == State::Idle {
                match cmd_rx.recv_timeout(CMD_POLL) {
                    Ok(cmd) => {
                        self.handle_command(cmd);
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return ExitReason::ChannelClosed
                    }
                }
            }
            match cmd_rx.try_recv() {
                Ok(cmd) => {
                    self.handle_command(cmd);
                    continue;
                }
                Err(mpsc::TryRecvError::Disconnected) => return ExitReason::ChannelClosed,
                Err(mpsc::TryRecvError::Empty) => {}
            }

            if self.state == State::Streaming {
                if let Err(e) = self.stream_once() {
                    eprintln!("[airplay] 推流错误，转入挂起: {e}");
                    self.state = State::Paused;
                    self.shared.playing.store(false, Ordering::Relaxed);
                }
            } else {
                // Paused：挂起等待命令
                match cmd_rx.recv_timeout(CMD_POLL) {
                    Ok(cmd) => self.handle_command(cmd),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return ExitReason::ChannelClosed
                    }
                }
            }
        }
    }

    fn handle_command(&mut self, cmd: PumpCommand) {
        match cmd {
            PumpCommand::Play => {
                if self.source.is_some() {
                    // wall clock 对齐当前进度，避免恢复瞬间的追帧风暴
                    self.rebase_wall_clock();
                    self.state = State::Streaming;
                    self.shared.playing.store(true, Ordering::Relaxed);
                }
            }
            PumpCommand::Pause => {
                self.flush().ok();
                self.state = State::Paused;
                self.shared.playing.store(false, Ordering::Relaxed);
            }
            PumpCommand::Stop => {
                self.flush().ok();
                self.source = None;
                self.state = State::Idle;
                self.sent_frames = 0;
                self.eof_at = None;
                self.shared.playing.store(false, Ordering::Relaxed);
                self.shared.position_ms.store(0, Ordering::Relaxed);
                self.shared.title.lock().unwrap().clear();
                self.shared.artist.lock().unwrap().clear();
            }
            PumpCommand::SetMedia { media, title, artist, duration_ms } => {
                self.title = title;
                self.artist = artist;
                *self.shared.title.lock().unwrap() = self.title.clone();
                *self.shared.artist.lock().unwrap() = self.artist.clone();
                self.shared.duration_ms.store(duration_ms, Ordering::Relaxed);
                match SourceInput::from_media(&media).and_then(|input| PcmSource::open(&input)) {
                    Ok(src) => {
                        // 换曲即播
                        self.flush().ok();
                        self.sent_frames = 0;
                        self.eof_at = None;
                        self.first_packet = true;
                        self.seq = self.session.start_seq;
                        self.rtptime = self.session.start_rtptime;
                        self.wall_start = Some(Instant::now());
                        self.state = State::Streaming;
                        self.shared.playing.store(true, Ordering::Relaxed);
                        self.shared.position_ms.store(0, Ordering::Relaxed);
                        self.source = Some(src);
                        eprintln!("[airplay] 开始推流: {} ({}ms)", self.title, duration_ms);
                    }
                    Err(e) => {
                        eprintln!("[airplay] 打开媒体源失败: {e}");
                        self.state = State::Idle;
                        self.shared.playing.store(false, Ordering::Relaxed);
                    }
                }
            }
            PumpCommand::Seek { secs } => {
                if let Some(src) = self.source.as_mut() {
                    match src.seek(secs) {
                        Ok(()) => {
                            self.flush().ok();
                            self.sent_frames = 0;
                            self.eof_at = None;
                            self.first_packet = true;
                            self.seq = self.session.start_seq;
                            self.rtptime = self.session.start_rtptime;
                            self.wall_start = Some(Instant::now());
                            self.shared
                                .position_ms
                                .store((secs * 1000.0) as u64, Ordering::Relaxed);
                            if self.state == State::Paused {
                                self.state = State::Streaming;
                                self.shared.playing.store(true, Ordering::Relaxed);
                            }
                        }
                        Err(e) => eprintln!("[airplay] seek 失败: {e}"),
                    }
                }
            }
            PumpCommand::SetVolume { percent } => {
                match self.send_rtsp(
                    "SET_PARAMETER",
                    Some("text/parameters"),
                    &format!("volume: {:.2}\r\n", volume_db(percent)),
                    None,
                ) {
                    Ok((resp, _)) if resp.status != 200 => {
                        eprintln!("[airplay] 音量设置失败: RTSP {}", resp.status)
                    }
                    Ok(_) => eprintln!("[airplay] 音量 {percent}% ({}dB)", volume_db(percent)),
                    Err(e) => eprintln!("[airplay] 音量设置失败: {e}"),
                }
            }
        }
    }

    /// 发送一包音频（含节拍控制与 EOF 收尾）。
    fn stream_once(&mut self) -> Result<(), String> {
        // EOF 收尾：补 0.25s 静音后 FLUSH 收工
        if let Some(eof_at) = self.eof_at {
            if self.sent_frames >= eof_at + EOF_DRAIN_FRAMES {
                self.flush().ok();
                let dur_ms = self.shared.duration_ms.load(Ordering::Relaxed);
                self.shared.position_ms.store(dur_ms, Ordering::Relaxed);
                self.shared.playing.store(false, Ordering::Relaxed);
                self.state = State::Idle;
                self.eof_at = None;
                eprintln!("[airplay] 推流自然结束: {}", self.title);
                return Ok(());
            }
        }

        let wall = self.wall_start.unwrap_or_else(Instant::now);
        let target_frames =
            (wall.elapsed().as_secs_f64() * SAMPLE_RATE as f64) as u64 + LEAD_FRAMES;

        if self.sent_frames < target_frames {
            // 滞后：追帧（读 + 编码 + 发）
            let src = self
                .source
                .as_mut()
                .ok_or_else(|| "无媒体源".to_string())?;
            let mut pcm = vec![0i16; FRAMES_PER_PACKET * 2];
            src.read_frames(&mut pcm, FRAMES_PER_PACKET)?;
            if src.is_eof() && self.eof_at.is_none() {
                self.eof_at = Some(self.sent_frames);
            }
            let alac = self
                .alac
                .get_or_insert_with(|| AlacEncoder::new().expect("ALAC encoder init"));
            let payload = alac.encode_frame(&pcm)?;
            self.send_audio_packet(&payload)?;
        } else {
            // 超前：睡到下一包 due
            let due_secs = (self.sent_frames - LEAD_FRAMES) as f64 / SAMPLE_RATE as f64;
            let due = wall + Duration::from_secs_f64(due_secs);
            let now = Instant::now();
            if due > now {
                std::thread::sleep(due - now);
            }
        }
        Ok(())
    }

    fn send_audio_packet(&mut self, payload: &[u8]) -> Result<(), String> {
        if self.audio_sock.is_none() {
            let sock = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
            self.audio_sock = Some(sock);
        }
        if self.sync.is_none() {
            let sock = self
                .audio_sock
                .as_ref()
                .expect("audio sock")
                .try_clone()
                .map_err(|e| e.to_string())?;
            self.sync = Some(SyncSender::new(
                sock,
                self.session.server_ip,
                self.session.server_control_port,
            ));
        }
        let sock = self.audio_sock.as_ref().expect("audio sock");
        let target = SocketAddrV4::new(self.session.server_ip, self.session.server_port);
        let header = rtp::build_audio_header(
            self.seq,
            self.rtptime,
            self.session.ssrc,
            self.first_packet,
        );
        let mut packet = Vec::with_capacity(12 + payload.len());
        packet.extend_from_slice(&header);
        packet.extend_from_slice(payload);
        sock.send_to(&packet, target)
            .map_err(|e| format!("RTP 发送失败: {e}"))?;

        self.sync
            .as_mut()
            .expect("sync sender")
            .tick(self.rtptime.wrapping_add(FRAMES_PER_PACKET as u32));

        self.first_packet = false;
        self.seq = self.seq.wrapping_add(1);
        self.rtptime = self.rtptime.wrapping_add(FRAMES_PER_PACKET as u32);
        self.sent_frames += FRAMES_PER_PACKET as u64;
        // 进度上报（LEAD 预填部分不计入可播位置）
        let played = self.sent_frames.saturating_sub(LEAD_FRAMES);
        self.shared
            .position_ms
            .store(played * 1000 / SAMPLE_RATE as u64, Ordering::Relaxed);
        Ok(())
    }

    /// 恢复播放时把 wall clock 对齐到当前进度。
    fn rebase_wall_clock(&mut self) {
        let base =
            (self.sent_frames.saturating_sub(LEAD_FRAMES)) as f64 / SAMPLE_RATE as f64;
        self.wall_start = Some(Instant::now() - Duration::from_secs_f64(base));
    }

    fn flush(&mut self) -> Result<(), String> {
        let (resp, _) = self.send_rtsp(
            "FLUSH",
            None,
            "",
            Some(&format!(
                "seq={};rtptime={}",
                self.seq.wrapping_add(1),
                self.rtptime
            )),
        )?;
        if resp.status != 200 {
            eprintln!("[airplay] FLUSH 响应: RTSP {}", resp.status);
        }
        Ok(())
    }

    /// 底层 RTSP 请求（经会话 TCP 连接）。
    fn send_rtsp(
        &mut self,
        method: &str,
        content_type: Option<&str>,
        body: &str,
        rtp_info: Option<&str>,
    ) -> Result<(RtspResponse, Option<String>), String> {
        rtsp_call(&mut self.session, method, &self.url, None, content_type, body, rtp_info)
    }
}
