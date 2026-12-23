// 控制通道帧协议统一在共享 core（xianyu_core::link_protocol）。
// 桌面端保留历史 Frame API（seq + String payload），供 control_channel server 使用。

pub use xianyu_core::link_protocol::{crc16_ccitt_false, is_known_type};

pub const PROTOCOL_VERSION: u8 = xianyu_core::link_protocol::K_LINK_PROTOCOL_VERSION;
pub const FRAME_MAGIC: [u8; 4] = xianyu_core::link_protocol::FRAME_MAGIC;
pub const HEADER_BYTES: usize = xianyu_core::link_protocol::FRAME_HEADER_BYTES;
pub const MAX_PAYLOAD_BYTES: usize = xianyu_core::link_protocol::K_MAX_PAYLOAD_BYTES;

pub const MSG_HELLO: u8 = xianyu_core::link_protocol::MSG_TYPE_HELLO;
pub const MSG_BYE: u8 = xianyu_core::link_protocol::MSG_TYPE_BYE;
pub const MSG_PING: u8 = xianyu_core::link_protocol::MSG_TYPE_PING;
pub const MSG_PONG: u8 = xianyu_core::link_protocol::MSG_TYPE_PONG;
pub const MSG_STATE: u8 = xianyu_core::link_protocol::MSG_TYPE_STATE;
pub const MSG_NOW_PLAYING: u8 = xianyu_core::link_protocol::MSG_TYPE_NOW_PLAYING;
pub const MSG_POSITION: u8 = xianyu_core::link_protocol::MSG_TYPE_POSITION;
pub const MSG_CMD: u8 = xianyu_core::link_protocol::MSG_TYPE_CMD;
pub const MSG_CHUNK: u8 = xianyu_core::link_protocol::K_MSG_CHUNK;

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub msg_type: u8,
    pub seq: u16,
    /// JSON 文本载荷
    pub payload: String,
}

pub fn encode_frame(msg_type: u8, seq: u16, payload: &str) -> Vec<u8> {
    xianyu_core::link_protocol::encode_frame(msg_type, seq, payload)
        .expect("control channel payload too large")
}

pub struct FrameDecoder {
    inner: xianyu_core::link_protocol::FrameDecoder,
}

impl Default for FrameDecoder {
    fn default() -> Self {
        Self::new()
    }
}

impl FrameDecoder {
    pub fn new() -> Self {
        Self {
            inner: xianyu_core::link_protocol::FrameDecoder::new(),
        }
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Vec<Frame> {
        self.inner
            .feed(bytes)
            .into_iter()
            .filter_map(|msg| {
                let msg_type = u8::try_from(msg.msg_type).ok()?;
                let payload = serde_json::to_string(&msg.payload).ok()?;
                Some(Frame {
                    msg_type,
                    seq: msg.seq,
                    payload,
                })
            })
            .collect()
    }
}
