use super::*;
use crate::control_channel::crypto::{
    c2s_info, pair_base_key, pair_client_proof, pair_master_key, pair_server_proof, s2c_info,
    token_client_proof, token_master_key, token_server_proof, EphemeralKey, FrameCipher,
};
use crate::control_channel::protocol::{Frame, FrameDecoder, MSG_HELLO, MSG_STATE};

fn test_token() -> String {
    "ab".repeat(32)
}

/// 测试鉴权桩：固定配对码 123456、固定 token。
struct TestAuth;

impl HelloAuth for TestAuth {
    fn enabled(&self) -> bool {
        true
    }

    fn verify_token_proof(
        &self,
        client_nonce: &str,
        device_name: &str,
        client_eph_b64: &str,
        proof: &str,
    ) -> Option<String> {
        let token = test_token();
        let expected = token_client_proof(&token, client_nonce, device_name, client_eph_b64)?;
        crypto::constant_time_eq_str(&expected, proof).then_some(token)
    }

    fn verify_pairing_proof(
        &self,
        client_nonce: &str,
        server_nonce: &str,
        client_eph_b64: &str,
        server_eph_b64: &str,
        shared_secret_hex: &str,
        _device_name: &str,
        proof: &str,
    ) -> Option<(String, Vec<u8>)> {
        let base = pair_base_key(
            "123456",
            client_nonce,
            server_nonce,
            client_eph_b64,
            server_eph_b64,
            shared_secret_hex,
        );
        let expected = pair_client_proof(
            &base,
            client_nonce,
            server_nonce,
            client_eph_b64,
            server_eph_b64,
        );
        crypto::constant_time_eq_str(&expected, proof).then(|| (test_token(), base))
    }
}

async fn read_frame(client: &mut TcpStream, dec: &mut FrameDecoder) -> Option<Frame> {
    let mut buf = [0u8; 4096];
    loop {
        let n = client.read(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        for frame in dec.feed(&buf[..n]) {
            return Some(frame);
        }
    }
}

fn assert_closed(client: &mut TcpStream) {
    let mut buf = [0u8; 64];
    let n = client.try_read(&mut buf).unwrap_or(0);
    assert_eq!(n, 0, "server should close connection after auth failure");
}

fn json_of(frame: &Frame) -> serde_json::Value {
    serde_json::from_str(&frame.payload).unwrap()
}

#[tokio::test]
async fn token_handshake_cmd_broadcast_and_encrypted_frames() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (event_tx, mut event_rx) = mpsc::channel(16);
    let guard = serve(listener, Arc::new(TestAuth), event_tx).await;

    let token = test_token();
    let client_nonce = "00112233445566778899aabbccddeeff";
    let client_key = EphemeralKey::generate().unwrap();
    let client_eph_b64 = crypto::encode_eph(&client_key.public_key);
    let proof = token_client_proof(&token, client_nonce, "测试手机", &client_eph_b64).unwrap();
    let hello = serde_json::json!({
        "ver": PROTOCOL_VERSION,
        "role": "remote",
        "name": "测试手机",
        "enc": ENC_ALGO,
        "nonce": client_nonce,
        "eph": client_eph_b64,
        "mode": "token",
        "proof": proof,
    });

    let mut client = TcpStream::connect(("127.0.0.1", guard.port)).await.unwrap();
    client
        .write_all(&encode_frame(MSG_HELLO, 1, &hello.to_string()))
        .await
        .unwrap();

    let mut dec = FrameDecoder::new();
    let resp_frame = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(resp_frame.msg_type, MSG_HELLO);
    let resp = json_of(&resp_frame);
    assert_eq!(resp["auth"], "ok");
    assert_eq!(resp["ver"], PROTOCOL_VERSION);
    // token 绝不出现在网络明文里
    assert!(!resp_frame.payload.contains(&token));
    let server_nonce = resp["nonce"].as_str().unwrap().to_string();
    let server_eph_b64 = resp["eph"].as_str().unwrap().to_string();
    assert_eq!(
        resp["proof"].as_str().unwrap(),
        token_server_proof(&token, client_nonce, &server_nonce, &client_eph_b64, &server_eph_b64)
            .unwrap()
    );

    // 客户端与响应中的临时公钥协商共享密钥，派生会话密钥
    let server_pub = crypto::decode_eph(&server_eph_b64).unwrap();
    let shared = client_key.agree(&server_pub).unwrap();
    let master = token_master_key(&token, client_nonce, &server_nonce, &hex::encode(&shared)).unwrap();
    let mut c2s = FrameCipher::derive(&master, &c2s_info(client_nonce, &server_nonce));
    let mut s2c = FrameCipher::derive(&master, &s2c_info(client_nonce, &server_nonce));

    let evt = event_rx.recv().await.unwrap();
    assert!(matches!(evt, ServerEvent::ClientConnected { .. }));

    // 加密 CMD → 服务端正确解密并上报
    let cmd_plain = r#"{"action":"seek","arg":{"pos":30.5}}"#;
    let sealed = c2s.seal(MSG_CMD, cmd_plain).unwrap();
    let cmd_frame = encode_frame(MSG_CMD, 2, &sealed);
    client.write_all(&cmd_frame).await.unwrap();
    match event_rx.recv().await.unwrap() {
        ServerEvent::Command { action, arg, .. } => {
            assert_eq!(action, "seek");
            assert_eq!(arg["pos"], 30.5);
        }
        other => panic!("expected command, got {other:?}"),
    }

    // 重放同一加密帧 + 明文 CMD 都必须被丢弃（不产生 Command 事件）
    client.write_all(&cmd_frame).await.unwrap();
    client
        .write_all(&encode_frame(MSG_CMD, 3, r#"{"action":"next"}"#))
        .await
        .unwrap();
    // 加密 PING → 收到加密且计数器连续的 PONG
    let sealed_ping = c2s.seal(MSG_PING, "{}").unwrap();
    client
        .write_all(&encode_frame(MSG_PING, 4, &sealed_ping))
        .await
        .unwrap();
    let pong = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(pong.msg_type, MSG_PONG);
    assert_eq!(s2c.open(MSG_PONG, &pong.payload).as_deref(), Some("{}"));

    // 广播状态帧 → 加密下发且可被客户端解密
    guard.broadcast(MSG_STATE, r#"{"isPlaying":true}"#);
    let state = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(state.msg_type, MSG_STATE);
    assert!(json_of(&state).get("e").is_some());
    assert_eq!(
        s2c.open(MSG_STATE, &state.payload).as_deref(),
        Some(r#"{"isPlaying":true}"#)
    );

    // 加密 BYE 断开 → 下一个事件必须是 ClientDisconnected（重放/明文 CMD 均未生效）
    let sealed_bye = c2s.seal(MSG_BYE, "{}").unwrap();
    client
        .write_all(&encode_frame(MSG_BYE, 5, &sealed_bye))
        .await
        .unwrap();
    let evt = event_rx.recv().await.unwrap();
    assert!(matches!(evt, ServerEvent::ClientDisconnected { .. }));
}

#[tokio::test]
async fn pairing_handshake_negotiates_ephemeral_key_and_encrypts_token() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (event_tx, _event_rx) = mpsc::channel(16);
    let guard = serve(listener, Arc::new(TestAuth), event_tx).await;

    let client_nonce = "00112233445566778899aabbccddeeff";
    let client_key = EphemeralKey::generate().unwrap();
    let client_eph_b64 = crypto::encode_eph(&client_key.public_key);
    let hello1 = serde_json::json!({
        "ver": PROTOCOL_VERSION,
        "role": "remote",
        "name": "新手机",
        "enc": ENC_ALGO,
        "nonce": client_nonce,
        "eph": client_eph_b64,
        "mode": "pairing",
    });
    let mut client = TcpStream::connect(("127.0.0.1", guard.port)).await.unwrap();
    client
        .write_all(&encode_frame(MSG_HELLO, 1, &hello1.to_string()))
        .await
        .unwrap();
    let mut dec = FrameDecoder::new();
    let challenge = read_frame(&mut client, &mut dec).await.unwrap();
    let challenge_json = json_of(&challenge);
    assert_eq!(challenge_json["auth"], "challenge");
    let server_nonce = challenge_json["nonce"].as_str().unwrap().to_string();
    let server_eph_b64 = challenge_json["eph"].as_str().unwrap().to_string();
    let server_pub = crypto::decode_eph(&server_eph_b64).unwrap();
    assert_eq!(challenge_json["iter"], KDF_ITERATIONS);

    let shared = client_key.agree(&server_pub).unwrap();
    let base = pair_base_key(
        "123456",
        client_nonce,
        &server_nonce,
        &client_eph_b64,
        &server_eph_b64,
        &hex::encode(&shared),
    );
    let proof = pair_client_proof(
        &base,
        client_nonce,
        &server_nonce,
        &client_eph_b64,
        &server_eph_b64,
    );
    let hello2 = serde_json::json!({
        "ver": PROTOCOL_VERSION,
        "role": "remote",
        "name": "新手机",
        "auth": "pair",
        "proof": proof,
    });
    client
        .write_all(&encode_frame(MSG_HELLO, 2, &hello2.to_string()))
        .await
        .unwrap();
    let accept_frame = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(accept_frame.msg_type, MSG_HELLO);
    // 接受帧必须是加密信封：token 不以明文出现在线上
    let envelope = json_of(&accept_frame);
    assert!(envelope.get("e").is_some());
    assert!(!accept_frame.payload.contains(&test_token()));
    let master = pair_master_key(&base);
    let mut s2c = FrameCipher::derive(&master, &s2c_info(client_nonce, &server_nonce));
    let plain = s2c.open(MSG_HELLO, &accept_frame.payload).unwrap();
    let accept: serde_json::Value = serde_json::from_str(&plain).unwrap();
    assert_eq!(accept["auth"], "ok");
    assert_eq!(accept["token"], test_token());
    assert_eq!(
        accept["proof"].as_str().unwrap(),
        pair_server_proof(
            &base,
            client_nonce,
            &server_nonce,
            &client_eph_b64,
            &server_eph_b64
        )
    );
}

#[tokio::test]
async fn legacy_hello_and_bad_token_are_rejected() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (event_tx, _event_rx) = mpsc::channel(16);
    let guard = serve(listener, Arc::new(TestAuth), event_tx).await;

    // 旧版 v1 明文 hello（携带 token/pairing_code）→ upgrade_required 并断开
    let legacy = serde_json::json!({"ver": 1, "role": "remote", "name": "旧手机", "token": "x"});
    let mut client = TcpStream::connect(("127.0.0.1", guard.port)).await.unwrap();
    client
        .write_all(&encode_frame(MSG_HELLO, 1, &legacy.to_string()))
        .await
        .unwrap();
    let mut dec = FrameDecoder::new();
    let resp = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(json_of(&resp)["auth"], "upgrade_required");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_closed(&mut client);

    // 错误 token 证明 → bad_token 并断开
    let client_key = EphemeralKey::generate().unwrap();
    let client_eph_b64 = crypto::encode_eph(&client_key.public_key);
    let bad_hello = serde_json::json!({
        "ver": PROTOCOL_VERSION,
        "role": "remote",
        "name": "陌生设备",
        "enc": ENC_ALGO,
        "nonce": "0011223344556677",
        "eph": client_eph_b64,
        "mode": "token",
        "proof": "00".repeat(32),
    });
    let mut client = TcpStream::connect(("127.0.0.1", guard.port)).await.unwrap();
    client
        .write_all(&encode_frame(MSG_HELLO, 1, &bad_hello.to_string()))
        .await
        .unwrap();
    let mut dec = FrameDecoder::new();
    let resp = read_frame(&mut client, &mut dec).await.unwrap();
    assert_eq!(json_of(&resp)["auth"], "bad_token");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_closed(&mut client);
}

#[tokio::test]
async fn probe_gets_challenge_with_name_only() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (event_tx, _event_rx) = mpsc::channel(16);
    let guard = serve(listener, Arc::new(TestAuth), event_tx).await;

    let probe = serde_json::json!({
        "ver": PROTOCOL_VERSION,
        "role": "remote",
        "name": "弦予音乐",
        "enc": ENC_ALGO,
        "nonce": "00112233445566778899aabbccddeeff",
        "mode": "probe",
    });
    let mut client = TcpStream::connect(("127.0.0.1", guard.port)).await.unwrap();
    client
        .write_all(&encode_frame(MSG_HELLO, 1, &probe.to_string()))
        .await
        .unwrap();
    let mut dec = FrameDecoder::new();
    let resp = read_frame(&mut client, &mut dec).await.unwrap();
    let resp_json = json_of(&resp);
    assert_eq!(resp_json["auth"], "challenge");
    assert_eq!(resp_json["role"], "desktop");
    assert!(!resp_json["name"].as_str().unwrap_or("").is_empty());
    assert!(resp_json.get("token").is_none());
}
