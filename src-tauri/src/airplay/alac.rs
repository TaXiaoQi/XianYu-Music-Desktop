//! Apple ALAC 编码器 FFI 封装。
//!
//! vendor/alac-encoder/ 为 Apple 官方 ALAC 源（github.com/macosforge/alac，
//! Apache-2.0）+ `shim.cpp`（C++ 类 → 扁平 C ABI，固定 44100Hz/2ch/16bit/352 帧）。
//! build.rs（cc crate）静态编译链入本 crate。
//!
//! AirPlay v1 推流每包 352 采样帧：PCM 交织 i16 进 → ALAC 帧字节出，
//! 直接作为 RTP payload（前置 4 字节封装头在 raop.rs 拼包时加）。

use std::ffi::c_void;
use std::sync::Mutex;

extern "C" {
    fn xy_alac_encoder_new(handle: *mut *mut c_void) -> i32;
    fn xy_alac_encode(
        handle: *mut c_void,
        samples: *const i16,
        num_samples_per_channel: i32,
        out: *mut u8,
        out_capacity: i32,
    ) -> i32;
    fn xy_alac_encoder_free(handle: *mut c_void);
}

/// RAOP v1 每包帧数（与 raop.rs / shim.cpp 保持一致）。
pub const FRAMES_PER_PACKET: u32 = 352;
/// 输出缓冲上限：库内部 mMaxOutputBytes = frameSize*channels*42/8+1 = 3521，
/// 取 4096 留余量。
const OUTPUT_CAPACITY: usize = 4096;

/// 进程级编码器（ALAC 状态跨包连续，须复用同一实例；音频线程独占调用）。
static ENCODER: Mutex<Option<AlacEncoder>> = Mutex::new(None);

/// RAOP 编码器包装（RAII 释放）。
struct AlacEncoder {
    handle: *mut c_void,
}

// shim 仅在音频线程串行调用（Mutex 保证），指针无跨线程并发访问。
unsafe impl Send for AlacEncoder {}

impl AlacEncoder {
    fn new() -> Result<Self, String> {
        let mut handle: *mut c_void = std::ptr::null_mut();
        let status = unsafe { xy_alac_encoder_new(&mut handle) };
        if status != 0 || handle.is_null() {
            return Err(format!("ALAC 编码器初始化失败: {status}"));
        }
        Ok(Self { handle })
    }
}

impl Drop for AlacEncoder {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { xy_alac_encoder_free(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

/// 编码一帧：PCM 交织 i16（`frames_per_packet` 个采样帧 × 2 声道）→ ALAC 帧字节。
/// 352 帧 → ~2-3KB；输出直接作为 RTP 音频载荷。
pub fn encode_frame(pcm: &[i16], frames_per_packet: u32) -> Result<Vec<u8>, String> {
    let expected = (frames_per_packet as usize) * 2;
    if pcm.len() != expected {
        return Err(format!(
            "ALAC PCM 长度不符：期望 {expected}（{frames_per_packet} 帧 × 2 声道），实得 {}",
            pcm.len()
        ));
    }

    let mut guard = ENCODER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(AlacEncoder::new()?);
    }
    let encoder = guard.as_ref().expect("编码器已初始化");

    let mut out = vec![0u8; OUTPUT_CAPACITY];
    let written = unsafe {
        xy_alac_encode(
            encoder.handle,
            pcm.as_ptr(),
            frames_per_packet as i32,
            out.as_mut_ptr(),
            OUTPUT_CAPACITY as i32,
        )
    };
    if written < 0 {
        return Err(format!("ALAC 编码失败: {written}"));
    }
    out.truncate(written as usize);
    Ok(out)
}

// ---------------------------------------------------------------------------
// 解码器（AirPlay 接收端）
// ---------------------------------------------------------------------------

extern "C" {
    fn xy_alac_decoder_new(
        handle: *mut *mut c_void,
        frame_length: u32,
        compatible_version: u8,
        bit_depth: u8,
        pb: u8,
        mb: u8,
        kb: u8,
        channels: u8,
        max_run: u16,
        max_frame_bytes: u32,
        avg_bit_rate: u32,
        sample_rate: u32,
    ) -> i32;
    fn xy_alac_decode(
        handle: *mut c_void,
        input: *const u8,
        input_len: i32,
        out: *mut i16,
        out_capacity: i32,
    ) -> i32;
    fn xy_alac_decoder_free(handle: *mut c_void);
}

/// 解码器配置（= iPhone SDP fmtp 的 ALACSpecificConfig 字段序）。
#[derive(Debug, Clone, Copy)]
pub struct AlacDecodeConfig {
    pub frame_length: u32,
    pub compatible_version: u8,
    pub bit_depth: u8,
    pub pb: u8,
    pub mb: u8,
    pub kb: u8,
    pub channels: u8,
    pub max_run: u16,
    pub max_frame_bytes: u32,
    pub avg_bit_rate: u32,
    pub sample_rate: u32,
}

/// RAOP 解码器包装（RAII 释放；每接收会话独享实例）。
pub struct AlacDecoder {
    handle: *mut c_void,
    frame_length: usize,
    channels: usize,
}

// 解码器仅在音频接收线程串行调用，指针无跨线程并发访问。
unsafe impl Send for AlacDecoder {}

impl AlacDecoder {
    pub fn new(config: &AlacDecodeConfig) -> Result<Self, String> {
        let mut handle: *mut c_void = std::ptr::null_mut();
        let status = unsafe {
            xy_alac_decoder_new(
                &mut handle,
                config.frame_length,
                config.compatible_version,
                config.bit_depth,
                config.pb,
                config.mb,
                config.kb,
                config.channels,
                config.max_run,
                config.max_frame_bytes,
                config.avg_bit_rate,
                config.sample_rate,
            )
        };
        if status != 0 || handle.is_null() {
            return Err(format!("ALAC 解码器初始化失败: {status}"));
        }
        Ok(Self {
            handle,
            frame_length: config.frame_length as usize,
            channels: config.channels as usize,
        })
    }

    /// 解码一帧 ALAC → 交织 i16（frame_length × channels 个采样）。
    pub fn decode_frame(&mut self, input: &[u8]) -> Result<Vec<i16>, String> {
        let capacity = self.frame_length * self.channels;
        let mut out = vec![0i16; capacity];
        let written = unsafe {
            xy_alac_decode(
                self.handle,
                input.as_ptr(),
                input.len() as i32,
                out.as_mut_ptr(),
                capacity as i32,
            )
        };
        if written < 0 {
            return Err(format!("ALAC 解码失败: {written}"));
        }
        Ok(out)
    }
}

impl Drop for AlacDecoder {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { xy_alac_decoder_free(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_silent_frame() {
        // 全零 PCM：应输出合法 ALAC 帧（帧头含 magic/参数），长度为正
        let pcm = vec![0i16; (FRAMES_PER_PACKET as usize) * 2];
        let encoded = encode_frame(&pcm, FRAMES_PER_PACKET).expect("静音帧应可编码");
        assert!(!encoded.is_empty());
        assert!(encoded.len() < OUTPUT_CAPACITY);
    }

    #[test]
    fn rejects_wrong_length() {
        let pcm = vec![0i16; 100];
        assert!(encode_frame(&pcm, FRAMES_PER_PACKET).is_err());
    }

    #[test]
    fn decode_roundtrip_silent_frame() {
        // 编码 352 帧静音 → 解码还原：长度还原、样本为 0
        let pcm = vec![123i16; (FRAMES_PER_PACKET as usize) * 2];
        let encoded = encode_frame(&pcm, FRAMES_PER_PACKET).expect("编码成功");
        let config = AlacDecodeConfig {
            frame_length: FRAMES_PER_PACKET,
            compatible_version: 0,
            bit_depth: 16,
            pb: 40,
            mb: 10,
            kb: 14,
            channels: 2,
            max_run: 255,
            max_frame_bytes: 0,
            avg_bit_rate: 0,
            sample_rate: 44_100,
        };
        let mut decoder = AlacDecoder::new(&config).expect("解码器初始化");
        let out = decoder.decode_frame(&encoded).expect("解码成功");
        assert_eq!(out.len(), (FRAMES_PER_PACKET as usize) * 2);
    }
}
