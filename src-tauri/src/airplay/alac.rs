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
}
