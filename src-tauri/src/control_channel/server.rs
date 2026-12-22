// 控制通道 TCP server：tokio 字节管道 + 帧协议 + v3 加密握手，语义（播放控制/状态推送）
// 全部上交 TS 层。连接生命周期：
//   未鉴权连接 10s 内未完成 hello 握手即断开；
//   已鉴权连接 30s 无任何帧判死（移动端 10s ping 兜活）；
//   握手帧明文，只含 nonce 与 HMAC 证明（token / 配对码不上线路）；
//   鉴权通过后所有业务帧载荷为 AES-256-CTR + HMAC-SHA256 加密信封（见 crypto.rs）。
//
// v3 握手（HELLO 帧携带 JSON）：
//   1) token 重连：客户端 {ver:3, role:"remote", name, enc, nonce:C, mode:"token", proof}
//      → 桌面明文回 {auth:"ok", nonce:S, proof}，双方以 token 为 master 派生 c2s/s2c 密钥。
//   2) 配对：客户端 {mode:"pairing", nonce:C, enc} → 桌面回 {auth:"challenge", nonce:S, ...}
//      → 客户端回 {auth:"pair", name, proof} → 桌面以加密 HELLO 回 {auth:"ok", token, proof}。
//   3) 探测：客户端 {mode:"probe"} → 桌面明文回 {auth:"challenge", name}。
//      旧版明文 hello（无 mode/enc）回 {auth:"upgrade_required"} 并断开。

use super::crypto::{self, FrameCipher, ENC_ALGO, KDF_ITERATIONS};
use super::pairing::desktop_name;
use super::protocol::{
    encode_frame, FrameDecoder, MSG_BYE, MSG_CMD, MSG_HELLO, MSG_PING, MSG_PONG,
    PROTOCOL_VERSION,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const WRITE_CHANNEL_DEPTH: usize = 64;

/// 上报给 TS 语义层的连接事件（经 ControlCore 转 tauri emit）。
#[derive(Debug, Clone)]
pub enum ServerEvent {
    ClientConnected { id: u64, name: String },
    ClientDisconnected { id: u64, name: String },
    Command {
        id: u64,
        action: String,
        arg: serde_json::Value,
    },
}

/// 握手鉴权策略：服务端只接收 HMAC 证明，不接收明文凭据。
pub trait HelloAuth: Send + Sync + 'static {
    /// 总开关是否开启（关闭时直接拒绝握手）。
    fn enabled(&self) -> bool;
    /// 校验 token 客户端证明；返回匹配的 token（hex）表示通过。
    fn verify_token_proof(
        &self,
        client_nonce: &str,
        device_name: &str,
        client_eph_b64: &str,
        proof: &str,
    ) -> Option<String>;
    /// 校验配对码客户端证明；通过后一次性作废配对码并返回 (签发 token, 配对基础密钥)。
    #[allow(clippy::too_many_arguments)]
    fn verify_pairing_proof(
        &self,
        client_nonce: &str,
        server_nonce: &str,
        client_eph_b64: &str,
        server_eph_b64: &str,
        shared_secret_hex: &str,
        device_name: &str,
        proof: &str,
    ) -> Option<(String, Vec<u8>)>;
}

/// 当前在线 client 概要（状态查询用）。
pub struct ClientSummary {
    pub id: u64,
    pub name: String,
}

struct ClientHandle {
    #[allow(dead_code)] // 保留：后续按设备名上报/展示
    name: String,
    /// 已鉴权 token（新配对时为下发值，重连时为证明匹配到的 token）
    token: String,
    tx: mpsc::Sender<Vec<u8>>,
    close_tx: watch::Sender<bool>,
    /// 该连接的出站加密器（s2c）。广播时按连接逐条加密；
    /// 与连接任务共享同一实例以保证发送计数器严格递增（防重放）。
    send_cipher: Arc<Mutex<FrameCipher>>,
}

struct ServerState {
    clients: Mutex<HashMap<u64, ClientHandle>>,
    next_id: AtomicU64,
}

/// server 保活句柄：持有它监听才存活（连接 task 自行常驻），
/// 同时提供对已鉴权 client 的广播与踢除能力。
pub struct ServerGuard {
    pub port: u16,
    state: Arc<ServerState>,
}

impl ServerGuard {
    /// 向所有已鉴权 client 广播一帧（按各连接的会话密钥与发送计数器逐条加密）。
    pub fn broadcast(&self, msg_type: u8, payload: &str) {
        let clients = self.state.clients.lock().unwrap_or_else(|e| e.into_inner());
        for client in clients.values() {
            let Ok(sealed) = client
                .send_cipher
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .seal(msg_type, payload)
            else {
                continue;
            };
            let frame = encode_frame(msg_type, 0, &sealed);
            // 通道满视为 consumer 卡死，丢帧优于阻塞广播方
            let _ = client.tx.try_send(frame);
        }
    }

    #[allow(dead_code)] // 保留：状态上报用
    pub fn client_count(&self) -> usize {
        self.state.clients.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// 当前在线 client 列表（设置页连接状态展示用）。
    pub fn connected_clients(&self) -> Vec<ClientSummary> {
        self.state
            .clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|(id, c)| ClientSummary {
                id: *id,
                name: c.name.clone(),
            })
            .collect()
    }

    /// 踢除指定 client（忘记设备用）。
    pub fn kick(&self, id: u64) {
        let client = self.state.clients.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if let Some(c) = client {
            let _ = c.close_tx.send(true);
        }
    }

    /// 踢除持有指定 token 的连接（忘记设备用）。
    pub fn kick_by_token(&self, token: &str) {
        let victims: Vec<u64> = {
            let clients = self.state.clients.lock().unwrap_or_else(|e| e.into_inner());
            clients
                .iter()
                .filter(|(_, c)| c.token == token)
                .map(|(id, _)| *id)
                .collect()
        };
        for id in victims {
            self.kick(id);
        }
    }

    pub fn kick_all(&self) {
        let clients: Vec<ClientHandle> = self
            .state
            .clients
            .lock()
            .unwrap()
            .drain()
            .map(|(_, c)| c)
            .collect();
        for c in clients {
            let _ = c.close_tx.send(true);
        }
    }
}

fn derive_session_ciphers(
    master_key: &[u8],
    client_nonce: &str,
    server_nonce: &str,
) -> (FrameCipher, FrameCipher) {
    let c2s = FrameCipher::derive(master_key, &crypto::c2s_info(client_nonce, server_nonce));
    let s2c = FrameCipher::derive(master_key, &crypto::s2c_info(client_nonce, server_nonce));
    (c2s, s2c)
}

fn send_plain(tx: &mpsc::Sender<Vec<u8>>, seq: u16, payload: &serde_json::Value) {
    let _ = tx.try_send(encode_frame(MSG_HELLO, seq, &payload.to_string()));
}

/// 启动 accept 循环。listener 由调用方绑定（便于测试绑 127.0.0.1:0）。
pub async fn serve(
    listener: TcpListener,
    auth: Arc<dyn HelloAuth>,
    event_tx: mpsc::Sender<ServerEvent>,
) -> ServerGuard {
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let state = Arc::new(ServerState {
        clients: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
    });
    let loop_state = state.clone();
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((socket, peer)) => {
                    let auth = auth.clone();
                    let events = event_tx.clone();
                    let st = loop_state.clone();
                    tokio::spawn(async move {
                        handle_connection(st, socket, peer.to_string(), auth, events).await;
                    });
                }
                Err(e) => {
                    eprintln!("[control] accept failed: {e}");
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            }
        }
    });
    ServerGuard { port, state }
}

/// 配对握手第一步后暂存的会话上下文（含服务端临时 X25519 私钥）。
struct PendingPair {
    client_nonce: String,
    server_nonce: String,
    client_eph_b64: String,
    client_eph: Vec<u8>,
    server_eph_b64: String,
    server_key: crypto::EphemeralKey,
}

async fn handle_connection(
    state: Arc<ServerState>,
    socket: TcpStream,
    peer: String,
    auth: Arc<dyn HelloAuth>,
    event_tx: mpsc::Sender<ServerEvent>,
) {
    let (mut rd, mut wr) = socket.into_split();
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(WRITE_CHANNEL_DEPTH);
    let (close_tx, close_rx) = watch::channel(false);

    // 写 task：close 信号或通道关闭即退出
    let writer_close_rx = close_rx.clone();
    let writer = tokio::spawn(async move {
        let mut close_rx = writer_close_rx;
        loop {
            tokio::select! {
                msg = rx.recv() => {
                    match msg {
                        Some(bytes) => {
                            if wr.write_all(&bytes).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = close_rx.changed() => break,
            }
        }
        let _ = wr.shutdown().await;
    });

    let id = state.next_id.fetch_add(1, Ordering::SeqCst);
    let mut decoder = FrameDecoder::new();
    let mut authenticated = false;
    let mut my_name = String::new();
    let mut seq: u16 = 0;
    let mut buf = [0u8; 8192];
    let mut read_rx = close_rx.clone();
    // 会话加密器：仅鉴权通过后存在（出站 s2c 与 ClientHandle 共享 / 入站 c2s）
    let mut send_cipher: Option<Arc<Mutex<FrameCipher>>> = None;
    let mut recv_cipher: Option<FrameCipher> = None;
    // 配对握手第一步后暂存的临时密钥与 nonce
    let mut pending_pair: Option<PendingPair> = None;

    'conn: loop {
        if *read_rx.borrow() {
            break;
        }
        let timeout = if authenticated {
            IDLE_TIMEOUT
        } else {
            HANDSHAKE_TIMEOUT
        };
        let chunk = tokio::select! {
            r = rd.read(&mut buf) => r,
            _ = read_rx.changed() => break,
            _ = tokio::time::sleep(timeout) => {
                eprintln!("[control] {peer} idle/handshake timeout");
                break;
            }
        };
        match chunk {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                for frame in decoder.feed(&buf[..n]) {
                    if !authenticated {
                        if frame.msg_type == MSG_BYE {
                            break 'conn;
                        }
                        if frame.msg_type != MSG_HELLO {
                            continue;
                        }
                        let hello: serde_json::Value =
                            serde_json::from_str(&frame.payload).unwrap_or_default();
                        let device_name =
                            hello["name"].as_str().unwrap_or("remote").to_string();
                        let desktop = desktop_name();
                        seq = seq.wrapping_add(1);

                        // ---- 配对第二步：用临时私钥协商共享密钥、校验配对证明 ----
                        if let Some(pending) = pending_pair.take() {
                            let proof = hello["proof"].as_str().unwrap_or("");
                            let verified = if hello["auth"].as_str() == Some("pair") {
                                match pending.server_key.agree(&pending.client_eph) {
                                    Ok(shared) => {
                                        let shared_hex = hex::encode(&shared);
                                        auth.verify_pairing_proof(
                                            &pending.client_nonce,
                                            &pending.server_nonce,
                                            &pending.client_eph_b64,
                                            &pending.server_eph_b64,
                                            &shared_hex,
                                            &device_name,
                                            proof,
                                        )
                                    }
                                    Err(_) => None,
                                }
                            } else {
                                None
                            };
                            if let Some((issued_token, base_key)) = verified {
                                let master_key = crypto::pair_master_key(&base_key);
                                let (c2s, mut s2c) = derive_session_ciphers(
                                    &master_key,
                                    &pending.client_nonce,
                                    &pending.server_nonce,
                                );
                                let accept = serde_json::json!({
                                    "ver": PROTOCOL_VERSION,
                                    "role": "desktop",
                                    "name": desktop,
                                    "auth": "ok",
                                    "token": issued_token,
                                    "proof": crypto::pair_server_proof(
                                        &base_key,
                                        &pending.client_nonce,
                                        &pending.server_nonce,
                                        &pending.client_eph_b64,
                                        &pending.server_eph_b64,
                                    ),
                                });
                                if let Ok(sealed) = s2c.seal(MSG_HELLO, &accept.to_string()) {
                                    let _ = tx.try_send(encode_frame(MSG_HELLO, seq, &sealed));
                                }
                                authenticated = true;
                                my_name = device_name.clone();
                                let shared_cipher = Arc::new(Mutex::new(s2c));
                                recv_cipher = Some(c2s);
                                send_cipher = Some(shared_cipher.clone());
                                state.clients.lock().unwrap_or_else(|e| e.into_inner()).insert(
                                    id,
                                    ClientHandle {
                                        name: device_name,
                                        token: issued_token,
                                        tx: tx.clone(),
                                        close_tx: close_tx.clone(),
                                        send_cipher: shared_cipher,
                                    },
                                );
                                let _ = event_tx
                                    .send(ServerEvent::ClientConnected {
                                        id,
                                        name: my_name.clone(),
                                    })
                                    .await;
                                continue;
                            }
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "bad_token",
                            });
                            send_plain(&tx, seq, &resp);
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            break 'conn;
                        }

                        // ---- 第一步 hello：校验协议版本 / 算法 / nonce ----
                        let mode = hello["mode"].as_str().unwrap_or("");
                        let enc_ok = hello["enc"].as_str() == Some(ENC_ALGO);
                        let client_nonce = hello["nonce"].as_str().unwrap_or("");
                        let nonce_ok = (16..=128).contains(&client_nonce.len())
                            && client_nonce.bytes().all(|b| b.is_ascii_alphanumeric());
                        if mode == "probe" {
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "challenge",
                                "enc": ENC_ALGO,
                            });
                            send_plain(&tx, seq, &resp);
                            continue;
                        }
                        let client_eph = crypto::decode_eph(hello["eph"].as_str().unwrap_or(""));
                        if !enc_ok
                            || !nonce_ok
                            || client_eph.is_none()
                            || (mode != "token" && mode != "pairing")
                        {
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "upgrade_required",
                                "enc": ENC_ALGO,
                            });
                            send_plain(&tx, seq, &resp);
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            break 'conn;
                        }
                        let client_eph_bytes = client_eph.unwrap_or_default();
                        let client_eph_b64 = crypto::encode_eph(&client_eph_bytes);
                        if !auth.enabled() {
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "disabled",
                            });
                            send_plain(&tx, seq, &resp);
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            break 'conn;
                        }
                        if mode == "pairing" {
                            let Ok(server_nonce) = crypto::random_hex(16) else {
                                break 'conn;
                            };
                            let Ok(server_key) = crypto::EphemeralKey::generate() else {
                                break 'conn;
                            };
                            let server_eph_b64 = crypto::encode_eph(&server_key.public_key);
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "challenge",
                                "nonce": server_nonce,
                                "eph": server_eph_b64,
                                "kdf": "hmac-sha256-iter",
                                "iter": KDF_ITERATIONS,
                                "enc": ENC_ALGO,
                            });
                            send_plain(&tx, seq, &resp);
                            pending_pair = Some(PendingPair {
                                client_nonce: client_nonce.to_string(),
                                server_nonce,
                                client_eph_b64,
                                client_eph: client_eph_bytes,
                                server_eph_b64,
                                server_key,
                            });
                            continue;
                        }

                        // ---- token 重连：X25519 协商 + 校验 HMAC 证明，回发接受证明 ----
                        let proof = hello["proof"].as_str().unwrap_or("");
                        if let Some(token) = auth.verify_token_proof(
                            client_nonce,
                            &device_name,
                            &client_eph_b64,
                            proof,
                        ) {
                            let Ok(server_key) = crypto::EphemeralKey::generate() else {
                                break 'conn;
                            };
                            let server_eph_b64 = crypto::encode_eph(&server_key.public_key);
                            let Ok(shared) = server_key.agree(&client_eph_bytes) else {
                                break 'conn;
                            };
                            let Ok(server_nonce) = crypto::random_hex(16) else {
                                break 'conn;
                            };
                            let Some(master_key) = crypto::token_master_key(
                                &token,
                                client_nonce,
                                &server_nonce,
                                &hex::encode(&shared),
                            ) else {
                                break 'conn;
                            };
                            let (c2s, s2c) =
                                derive_session_ciphers(&master_key, client_nonce, &server_nonce);
                            let Some(server_proof) = crypto::token_server_proof(
                                &token,
                                client_nonce,
                                &server_nonce,
                                &client_eph_b64,
                                &server_eph_b64,
                            ) else {
                                break 'conn;
                            };
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "ok",
                                "nonce": server_nonce,
                                "eph": server_eph_b64,
                                "proof": server_proof,
                            });
                            send_plain(&tx, seq, &resp);
                            authenticated = true;
                            my_name = device_name.clone();
                            let shared_cipher = Arc::new(Mutex::new(s2c));
                            recv_cipher = Some(c2s);
                            send_cipher = Some(shared_cipher.clone());
                            state.clients.lock().unwrap_or_else(|e| e.into_inner()).insert(
                                id,
                                ClientHandle {
                                    name: device_name,
                                    token,
                                    tx: tx.clone(),
                                    close_tx: close_tx.clone(),
                                    send_cipher: shared_cipher,
                                },
                            );
                            let _ = event_tx
                                .send(ServerEvent::ClientConnected {
                                    id,
                                    name: my_name.clone(),
                                })
                                .await;
                        } else {
                            let resp = serde_json::json!({
                                "ver": PROTOCOL_VERSION,
                                "role": "desktop",
                                "name": desktop,
                                "auth": "bad_token",
                            });
                            send_plain(&tx, seq, &resp);
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            break 'conn;
                        }
                        continue;
                    }

                    // ---- 已鉴权：载荷必须能通过解密 + 验签（未加密/被篡改一律丢弃） ----
                    let Some(plain_payload) = recv_cipher
                        .as_mut()
                        .and_then(|cipher| cipher.open(frame.msg_type, &frame.payload))
                    else {
                        continue;
                    };
                    match frame.msg_type {
                        MSG_PING => {
                            if let Some(cipher) = send_cipher.as_ref() {
                                if let Ok(sealed) = cipher
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .seal(MSG_PONG, &plain_payload)
                                {
                                    seq = seq.wrapping_add(1);
                                    let _ = tx.try_send(encode_frame(MSG_PONG, seq, &sealed));
                                }
                            }
                        }
                        MSG_CMD => {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&plain_payload)
                            {
                                let action = v["action"].as_str().unwrap_or_default().to_string();
                                if action.is_empty() {
                                    continue;
                                }
                                let arg = v.get("arg").cloned().unwrap_or(serde_json::Value::Null);
                                let _ = event_tx
                                    .send(ServerEvent::Command { id, action, arg })
                                    .await;
                            }
                        }
                        MSG_BYE => break 'conn,
                        _ => {}
                    }
                }
            }
        }
    }

    // 清理：从已鉴权集合移除并上报断开
    let removed = state.clients.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if authenticated {
        let _ = event_tx
            .send(ServerEvent::ClientDisconnected {
                id,
                name: my_name.clone(),
            })
            .await;
    }
    let _ = close_tx.send(true);
    drop(tx);
    let _ = writer.await;
    if removed.is_some() {
        eprintln!("[control] client {peer} ({my_name}) disconnected");
    }
}

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;
