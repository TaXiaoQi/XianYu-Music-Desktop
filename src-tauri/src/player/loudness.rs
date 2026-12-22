// 响度归一化模块（桌面端 rodio Source 适配层）。
//
// ReplayGain 标签解析、song_loudness 读写、播放增益计算、GainRamp 斜坡
// 全部统一在共享 core（xianyu_core::player::loudness）；本文件只保留
// rodio `Source` 包装，把 Core 的 GainRamp 接入桌面音频管线。

use core::time::Duration;

use rodio::source::SeekError;
use rodio::Source;

pub use xianyu_core::player::loudness::{
    calculate_playback_gain, create_pending_loudness_record, extract_replaygain_from_path,
    get_song_loudness_record, process_song_on_play, upsert_song_loudness_record, GainRamp,
    LoudnessRecord, VolumeNormalizerHandle,
};

/// 帧级刷新斜坡值的音量归一化 Source（桌面 rodio 管线专用）。
pub struct VolumeNormalizer<I> {
    upstream: I,
    curve: GainRamp,
    lanes: u16,
    lane_pos: u16,
    lane_gain: f32,
}

impl<I> VolumeNormalizer<I>
where
    I: Source<Item = f32>,
{
    pub fn new(inner: I, initial_gain: f32, ramp_ms: u32) -> (Self, VolumeNormalizerHandle) {
        let curve = GainRamp::new(initial_gain, inner.sample_rate(), ramp_ms);
        let handle = curve.get_handle();
        let lanes = inner.channels();
        (
            Self {
                upstream: inner,
                curve,
                lanes,
                lane_pos: 0,
                lane_gain: initial_gain,
            },
            handle,
        )
    }
}

impl<I> Iterator for VolumeNormalizer<I>
where
    I: Source<Item = f32>,
{
    type Item = I::Item;

    #[inline]
    fn next(&mut self) -> Option<f32> {
        let raw = self.upstream.next()?;

        if self.lane_pos == 0 {
            self.lane_gain = self.curve.next_frame_gain();
        }

        self.lane_pos += 1;
        if self.lane_pos >= self.lanes {
            self.lane_pos = 0;
        }

        Some(raw * self.lane_gain)
    }
}

impl<I> Source for VolumeNormalizer<I>
where
    I: Source<Item = f32>,
{
    #[inline]
    fn channels(&self) -> u16 {
        self.upstream.channels()
    }
    #[inline]
    fn sample_rate(&self) -> u32 {
        self.upstream.sample_rate()
    }
    #[inline]
    fn current_frame_len(&self) -> Option<usize> {
        self.upstream.current_frame_len()
    }
    #[inline]
    fn total_duration(&self) -> Option<Duration> {
        self.upstream.total_duration()
    }

    /// seek 时把声道位置重置到帧首，避免跨帧错位。
    #[inline]
    fn try_seek(&mut self, target: Duration) -> Result<(), SeekError> {
        self.lane_pos = 0;
        self.upstream.try_seek(target)
    }
}
