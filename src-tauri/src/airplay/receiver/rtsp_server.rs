//! RTSP 服务端（AirPlay 接收端）：TCP 监听 + 请求解析 + 会话装配。
//!
//! 支持方法：OPTIONS（能力应答）、ANNOUNCE（SDP → ALAC fmtp 配置）、
//! SETUP（绑定 UDP 三端口并应答 server_port/control_port/timing_port）、
//! RECORD（起播）、FLUSH（暂停）、SET_PARAMETER（volume 调节）、TEARDOWN（停会话）。
//! 单会话模型：新连接建立即顶替旧会话（stop 旧线程组）。

use super::audio_rx::{self, RxSockets};
use super::output::ReceiverSource;
use super::ReceiverShared;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

// convert_samples（i16→f32）由 rodio::Source 扩展 trait 提供
use rodio::Source as _;

/// RTSP 会话标识（固定值即可，单会话模型）。
const SESSION_ID: &str = "XYRECV";

/// 启动 RTSP 服务线程。返回（端口、总停开关、共享状态）。
pub fn spawn(instance_name: &str) -> Result<(u16, Arc<AtomicBool>, Arc<ReceiverShared>), String> {
    let listener = TcpListener::bind(("0.0.0.0", 0))
        .map_err(|e| format!("AirPlay 接收端 RTSP 监听失败: {e}"))?;
    let rtsp_port = listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| format!("AirPlay 接收端 RTSP 端口读取失败: {e}"))?;
    let _ = listener.set_nonblocking(true);

    let stop = Arc::new(AtomicBool::new(false));
    let shared = Arc::new(ReceiverShared::new());
    let stop_for_thread = stop.clone();
    let shared_for_thread = shared.clone();
    let name_for_thread = instance_name.to_string();
    std::thread::Builder::new()
        .name("airplay-receiver-rtsp".into())
        .spawn(move || run_listener(listener, stop_for_thread, shared_for_thread, name_for_thread))
        .map_err(|e| format!("AirPlay 接收端 RTSP 线程启动失败: {e}"))?;
    Ok((rtsp_port, stop, shared))
}

fn run_listener(
    listener: TcpListener,
    stop: Arc<AtomicBool>,
    shared: Arc<ReceiverShared>,
    instance_name: String,
) {
    let _ = listener.set_nonblocking(true);
    while !stop.load(Ordering::Relaxed) {
        // 非阻塞轮询 accept（200ms 节拍响应总停开关）
        match listener.accept() {
            Ok((stream, peer)) => {
                let _ = stream.set_nodelay(true);
                let shared_for_conn = shared.clone();
                let name_for_conn = instance_name.clone();
                let stop_for_conn = stop.clone();
                let _ = std::thread::Builder::new()
                    .name("airplay-receiver-conn".into())
                    .spawn(move || {
                        handle_connection(stream, peer.to_string(), shared_for_conn, name_for_conn, stop_for_conn)
                    });
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(error) => {
                eprintln!("[airplay_receiver] RTSP accept 失败: {error}");
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    }
}

/// RTSP 请求。
struct RtspRequest {
    method: String,
    #[allow(dead_code)]
    uri: String,
    cseq: u32,
    headers: Vec<(String, String)>,
    body: String,
}

impl RtspRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// 从流读一条请求（\r\n\r\n 分界 + Content-Length body）。
fn read_request(reader: &mut BufReader<TcpStream>) -> Result<RtspRequest, String> {
    let mut request_line = String::new();
    reader
        .read_line(&mut request_line)
        .map_err(|e| format!("RTSP 请求行读取失败: {e}"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| format!("RTSP 请求行异常: {request_line:?}"))?
        .to_string();
    let uri = parts.next().unwrap_or("*").to_string();
    if parts.next().is_none() {
        return Err(format!("RTSP 请求行异常: {request_line:?}"));
    }

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|e| format!("RTSP 头读取失败: {e}"))?;
        if read == 0 {
            return Err("RTSP 连接关闭".into());
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim().to_string();
            let value = value.trim().to_string();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = value.parse().unwrap_or(0);
            }
            headers.push((key, value));
        }
    }
    let mut body = vec![0u8; content_length.min(64 * 1024)];
    if !body.is_empty() {
        reader
            .read_exact(&mut body)
            .map_err(|e| format!("RTSP body 读取失败: {e}"))?;
    }
    let cseq = headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("cseq"))
        .and_then(|(_, value)| value.parse().ok())
        .unwrap_or(0);
    Ok(RtspRequest {
        method,
        uri,
        cseq,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

fn respond(
    stream: &mut TcpStream,
    cseq: u32,
    extra_headers: &[(&str, String)],
) -> Result<(), String> {
    let mut response = format!("RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\n");
    for (key, value) in extra_headers {
        response.push_str(key);
        response.push_str(": ");
        response.push_str(value);
        response.push_str("\r\n");
    }
    response.push_str("\r\n");
    stream
        .write_all(response.as_bytes())
        .map_err(|e| format!("RTSP 应答发送失败: {e}"))
}

/// 处理一条 RTSP 连接（推流端会话生命周期）。
fn handle_connection(
    stream: TcpStream,
    peer: String,
    shared: Arc<ReceiverShared>,
    instance_name: String,
    server_stop: Arc<AtomicBool>,
) {
    let mut reader = BufReader::new(stream);
    let mut session: Option<ActiveSession> = None;

    loop {
        let request = match read_request(&mut reader) {
            Ok(request) => request,
            Err(_) => break,
        };
        let stream = reader.get_mut();

        match request.method.as_str() {
            "OPTIONS" => {
                if respond(
                    stream,
                    request.cseq,
                    &[(
                        "Public",
                        "OPTIONS, ANNOUNCE, SETUP, RECORD, FLUSH, SET_PARAMETER, TEARDOWN".into(),
                    )],
                )
                .is_err()
                {
                    break;
                }
            }
            "ANNOUNCE" => {
                // SDP body：a=fmtp:<pt> <11 个数值>（ALACSpecificConfig 字段序）
                let fmtp = request
                    .body
                    .lines()
                    .find_map(|line| {
                        let line = line.trim();
                        line.strip_prefix("a=fmtp:")
                            .and_then(|rest| rest.split_once(' ').map(|(_, config)| config.trim().to_string()))
                    })
                    .unwrap_or_default();
                let config = match audio_rx::parse_fmtp_config(&fmtp) {
                    Ok(config) => config,
                    Err(error) => {
                        eprintln!("[airplay_receiver] {error}（用默认 352/16bit/2ch 兜底）");
                        audio_rx::parse_fmtp_config("352 0 16 40 10 14 2 255 0 0 44100")
                            .expect("默认 fmtp 合法")
                    }
                };
                let _ = instance_name; // SDP s= 行即为推流端给的名称，这里用接收端实例名兜底
                respond(stream, request.cseq, &[("Session", SESSION_ID.into())])
                    .map_err(|_| ())
                    .ok();
                ANNOUNCED_CONFIG.lock().unwrap_or_else(|e| e.into_inner()).replace(config);
            }
            "SETUP" => {
                // 方向相反：我们绑定 UDP 三端口并在应答中宣告
                let sockets = match RxSockets::bind() {
                    Ok(sockets) => sockets,
                    Err(error) => {
                        eprintln!("[airplay_receiver] {error}");
                        break;
                    }
                };
                let (audio_port, control_port, timing_port) = sockets.ports();
                let config = ANNOUNCED_CONFIG
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                    .expect("SETUP 前 ANNOUNCE 必须先到");
                let transport = format!(
                    "RTP/AVP/UDP;unicast;mode=record;server_port={audio_port};control_port={control_port};timing_port={timing_port}"
                );
                if respond(
                    stream,
                    request.cseq,
                    &[("Transport", transport), ("Session", SESSION_ID.into())],
                )
                .is_err()
                {
                    break;
                }
                // 音频接收 + 输出线程组
                let audio_stop = Arc::new(AtomicBool::new(false));
                let shared_for_audio = shared.clone();
                let audio_stop_for_thread = audio_stop.clone();
                let output_source = ReceiverSource::spawn_output(shared.clone(), audio_stop.clone());
                let output_alive = output_source.alive();
                let output_handle = std::thread::Builder::new()
                    .name("airplay-receiver-output".into())
                    .spawn(move || play_source(output_source, output_alive))
                    .ok();
                let audio_handle = std::thread::Builder::new()
                    .name("airplay-receiver-audio".into())
                    .spawn(move || {
                        audio_rx::run_audio_rx(sockets, config, shared_for_audio, audio_stop_for_thread, output_handle.unwrap_or_else(spawn_noop_join))
                    })
                    .ok();
                session = Some(ActiveSession {
                    audio_stop,
                    audio_handle,
                });
                *shared.client_name.lock().unwrap_or_else(|e| e.into_inner()) = peer.clone();
            }
            "RECORD" => {
                shared.playing.store(true, Ordering::Relaxed);
                if respond(
                    stream,
                    request.cseq,
                    &[("Session", SESSION_ID.into()), ("RTP-Info", "seq=0;rtptime=0".into())],
                )
                .is_err()
                {
                    break;
                }
            }
            "FLUSH" => {
                shared.playing.store(false, Ordering::Relaxed);
                shared.clear_fifo();
                let _ = respond(stream, request.cseq, &[("Session", SESSION_ID.into())]);
            }
            "SET_PARAMETER" => {
                // body: volume: -20.000000（-30..0 dB）
                if let Some(line) = request.body.lines().find(|line| line.trim().to_lowercase().starts_with("volume")) {
                    if let Some(db) = line.split_once(':').and_then(|(_, value)| value.trim().parse::<f32>().ok()) {
                        let percent = (((db + 30.0) / 30.0).clamp(0.0, 1.0) * 100.0).round() as u32;
                        shared.volume_percent.store(percent, Ordering::Relaxed);
                    }
                }
                let _ = respond(stream, request.cseq, &[("Session", SESSION_ID.into())]);
            }
            "TEARDOWN" => {
                let _ = respond(stream, request.cseq, &[("Session", SESSION_ID.into())]);
                break;
            }
            _ => {
                let _ = respond(stream, request.cseq, &[]);
            }
        }
        if server_stop.load(Ordering::Relaxed) {
            break;
        }
    }

    // 连接结束：停会话（不清接收端 enabled 状态——发送端随时可重新连入）
    if let Some(mut session) = session {
        session.audio_stop.store(true, Ordering::SeqCst);
        if let Some(handle) = session.audio_handle.take() {
            let _ = handle.join();
        }
    }
    shared.playing.store(false, Ordering::Relaxed);
    shared.clear_fifo();
    *shared.client_name.lock().unwrap_or_else(|e| e.into_inner()) = String::new();
}

/// ANNOUNCE 暂存的解码配置（SETUP 消费；单连接串行，Mutex 即可）。
static ANNOUNCED_CONFIG: Mutex<Option<crate::airplay::alac::AlacDecodeConfig>> = Mutex::new(None);

/// 活跃音频会话句柄。
struct ActiveSession {
    audio_stop: Arc<AtomicBool>,
    audio_handle: Option<std::thread::JoinHandle<()>>,
}

/// rodio 输出：默认输出设备 + Sink 播放（不占用独占会话）。
fn play_source(
    source: super::output::ReceiverSource,
    alive: Arc<AtomicBool>,
) {
    let Ok((stream, handle)) = rodio::OutputStream::try_default() else {
        eprintln!("[airplay_receiver] 打开输出设备失败");
        alive.store(false, Ordering::Relaxed);
        return;
    };
    let Ok(sink) = rodio::Sink::try_new(&handle) else {
        eprintln!("[airplay_receiver] 创建 Sink 失败");
        alive.store(false, Ordering::Relaxed);
        return;
    };
    sink.append(source.convert_samples::<f32>());
    sink.play();
    // stream/sink 持续到会话结束（alive 翻转即音频线程已退）
    while alive.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(100));
    }
    sink.stop();
    drop(stream);
}

/// 音频线程 join 句柄兜底（Builder 失败时占位）。
fn spawn_noop_join() -> std::thread::JoinHandle<()> {
    std::thread::spawn(|| {})
}
