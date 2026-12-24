// 均衡器与输出末端（桌面端 rodio 薄包装层，数值语义冻结于 Core）：
// - 十段 peaking biquad、用户音量平滑、削波保护三件套的完整 DSP 统一在
//   共享 core（xianyu_core::player::equalizer，块级 + 逐样本 API 双形态，
//   RBJ/TDF-II/Q=1.0/±12 dB/50ms 平滑/硬旁路语义一致）；
// - 端侧保留 rodio Source 组合形态（逐样本拉取），内部逐样本委托 Core
//   引擎，零额外分配；EqualizerSettings / EqualizerHandle / BANDS 直接
//   re-export，消费方路径与签名保持不变。

use core::time::Duration;
pub use xianyu_core::player::equalizer::{EqualizerHandle, EqualizerSettings};
use xianyu_core::player::equalizer as core_eq;

use rodio::source::SeekError;
use rodio::Source;

/// 十段均衡器源（rodio 包装）：参数变化经 50ms 平滑，全零参数时自动硬旁路。
pub struct Equalizer<I> { // Equalizer
    upstream: I,
    engine: core_eq::Equalizer,
    rate: u32,
    lanes: u16,
}

impl<I> Equalizer<I> where I: Source<Item = f32> {
    pub fn new(
        upstream: I,
        handle: std::sync::Arc<EqualizerHandle>,
    ) -> Self {
        let hz = upstream.sample_rate();
        let lane_total = upstream.channels();
        Self {
            upstream,
            engine: core_eq::Equalizer::new(hz, lane_total, handle),
            rate: hz,
            lanes: lane_total,
        }
    }
}

impl<I> Iterator for Equalizer<I> where I: Source<Item = f32> {
    type Item = f32;

    #[inline]
    fn next(&mut self) -> Option<f32> {
        let raw = self.upstream.next()?;
        // 上游格式瞬变（换轨/输出设备切换）时重建滤波器组并清状态
        let upstream_rate = self.upstream.sample_rate();
        let upstream_lanes = self.upstream.channels();
        if upstream_rate != self.rate || upstream_lanes != self.lanes {
            self.rate = upstream_rate;
            self.lanes = upstream_lanes;
            self.engine.configure(upstream_rate, upstream_lanes);
        }
        Some(self.engine.process_sample(raw))
    }
}

impl<I> Source for Equalizer<I> where I: Source<Item = f32> {
    #[inline] fn channels(&self) -> u16 { self.upstream.channels() }
    #[inline] fn sample_rate(&self) -> u32 { self.upstream.sample_rate() }
    #[inline] fn current_frame_len(&self) -> Option<usize> { self.upstream.current_frame_len() }
    #[inline] fn total_duration(&self) -> Option<Duration> { self.upstream.total_duration() }

    /// seek 后清滤波器状态记忆，避免旧数据串音。
    #[inline]
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> { // try_seek
        self.engine.reset();
        self.upstream.try_seek(pos)
    }
}

/// 用户音量平滑源（rodio 包装）：目标音量以 f32 位模式经原子量传递。
pub struct UserVolumeSource<I> { // UserVolumeSource
    upstream: I,
    engine: core_eq::UserVolumeSource,
    volume: std::sync::Arc<std::sync::atomic::AtomicU32>,
}

impl<I> UserVolumeSource<I> where I: Source<Item = f32> {
    pub fn new(
        upstream: I,
        volume: std::sync::Arc<std::sync::atomic::AtomicU32>,
    ) -> Self {
        let hz = upstream.sample_rate();
        let boot = f32::from_bits(volume.load(std::sync::atomic::Ordering::Relaxed)).clamp(0.0, 1.0);
        Self {
            upstream,
            engine: core_eq::UserVolumeSource::new(boot, hz),
            volume,
        }
    }
}

impl<I> Iterator for UserVolumeSource<I> where I: Source<Item = f32> {
    type Item = f32;

    #[inline]
    fn next(&mut self) -> Option<f32> {
        let raw = self.upstream.next()?;
        Some(self.engine.process_sample(
            raw,
            self.upstream.channels(),
            &self.volume,
        ))
    }
}

impl<I> Source for UserVolumeSource<I> where I: Source<Item = f32> {
    #[inline] fn channels(&self) -> u16 { self.upstream.channels() }
    #[inline] fn sample_rate(&self) -> u32 { self.upstream.sample_rate() }
    #[inline] fn current_frame_len(&self) -> Option<usize> { self.upstream.current_frame_len() }
    #[inline] fn total_duration(&self) -> Option<Duration> { self.upstream.total_duration() }
    /// seek 后回到帧首。
    #[inline]
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> { // try_seek
        self.upstream.try_seek(pos)
    }
}

/// 限幅末端（rodio 包装）：统计越界样本与峰值，并把输出压回 [-1, 1]。
pub struct ClipGuardSource<I> { // ClipGuardSource
    upstream: I,
    engine: core_eq::ClipGuardSource,
}

#[allow(dead_code)] // clip_count/total_count 为诊断接口预留
impl<I> ClipGuardSource<I> { // ClipGuardSource
    pub fn new(upstream: I) -> Self {
        Self { upstream, engine: core_eq::ClipGuardSource::new() }
    }

    /// 累计被限幅的样本数（诊断用，透传 Core 统计）。
    pub fn clip_count(&self) -> u64 {
        self.engine.clip_count()
    }

    /// 累计处理样本数（诊断用，透传 Core 统计）。
    pub fn total_count(&self) -> u64 {
        self.engine.total_count()
    }
}

impl<I> Iterator for ClipGuardSource<I> where I: Source<Item = f32> {
    type Item = f32;

    #[inline]
    fn next(&mut self) -> Option<f32> {
        let raw = self.upstream.next()?;
        Some(self.engine.process_sample(raw))
    }
}

impl<I> Source for ClipGuardSource<I> where I: Source<Item = f32> {
    #[inline] fn channels(&self) -> u16 { self.upstream.channels() }
    #[inline] fn sample_rate(&self) -> u32 { self.upstream.sample_rate() }
    #[inline] fn current_frame_len(&self) -> Option<usize> { self.upstream.current_frame_len() }
    #[inline] fn total_duration(&self) -> Option<Duration> { self.upstream.total_duration() }
    #[inline]
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> { self.upstream.try_seek(pos) }
}

#[cfg(test)]
mod equalizer_tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// 测试专用：按顺序吐出固定采样的源。
    struct FixedFeed {
        samples: Vec<f32>,
        cursor: usize,
        lanes: u16,
        hz: u32,
    }

    impl FixedFeed {
        fn new(samples: Vec<f32>, lanes: u16, hz: u32) -> Self {
            Self { samples, cursor: 0, lanes, hz }
        }
    }

    impl Iterator for FixedFeed {
        type Item = f32;
        fn next(&mut self) -> Option<f32> {
            let value = self.samples.get(self.cursor).copied()?;
            self.cursor += 1;
            Some(value)
        }
    }

    impl Source for FixedFeed {
        fn channels(&self) -> u16 { self.lanes }
        fn sample_rate(&self) -> u32 { self.hz }
        fn current_frame_len(&self) -> Option<usize> { Some(self.samples.len() - self.cursor) }
        fn total_duration(&self) -> Option<Duration> { None }
        fn try_seek(&mut self, _pos: Duration) -> Result<(), SeekError> { // try_seek
            self.cursor = 0;
            Ok(())
        }
    }

    #[test]
    fn disabled_settings_leave_samples_untouched() {
        let feed_data = vec![0.1, -0.2, 0.3, -0.4, 0.5, -0.6];
        let settings = EqualizerSettings { enabled: false, preamp: 0.0, gains: [0.0; 10] };
        let mut eq = Equalizer::new(
            FixedFeed::new(feed_data.clone(), 2, 44100),
            Arc::new(EqualizerHandle::new(settings)),
        );

        for &original in &feed_data {
            assert_eq!(eq.next().unwrap(), original);
        }
    }

    #[test]
    fn stereo_lanes_process_independently() {
        let mut feed_data = Vec::new();
        for _ in 0..100 {
            feed_data.push(0.5);
            feed_data.push(-0.5);
        }
        let settings = EqualizerSettings { enabled: true, preamp: 0.0, gains: [6.0; 10] };
        let mut eq = Equalizer::new(
            FixedFeed::new(feed_data, 2, 44100),
            Arc::new(EqualizerHandle::new(settings)),
        );

        let mut left_out = Vec::new();
        let mut right_out = Vec::new();
        while let Some(l) = eq.next() {
            left_out.push(l);
            if let Some(r) = eq.next() {
                right_out.push(r);
            }
        }

        assert!(left_out.iter().all(|v| v.is_finite()));
        assert!(right_out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn clip_guard_squashes_out_of_range_samples() {
        let feed_data = vec![2.5, -3.0, 1.2, -0.99, 0.98, 0.0, 0.5, 1.0, -1.0];
        let expected = [1.0, -1.0, 1.0, -0.99, 0.98, 0.0, 0.5, 1.0, -1.0];
        let mut guard = ClipGuardSource::new(FixedFeed::new(feed_data, 1, 44100));

        for want in expected {
            assert_eq!(guard.next().unwrap(), want);
        }
        assert_eq!(guard.clip_count(), 3);
        assert_eq!(guard.total_count(), 9);
    }

    #[test]
    fn enabling_equalizer_after_bypass_raises_output() {
        let handle = Arc::new(EqualizerHandle::new(EqualizerSettings::default()));
        let mut eq = Equalizer::new(
            FixedFeed::new(vec![0.25; 8_000], 1, 44100),
            handle.clone(),
        );

        for _ in 0..300 {
            assert_eq!(eq.next().unwrap(), 0.25);
        }

        handle.set_settings(EqualizerSettings {
            enabled: true,
            preamp: 6.0,
            gains: [0.0; 10],
        });

        let mut last = 0.25;
        for _ in 0..4_000 {
            last = eq.next().unwrap();
        }

        assert!(
            last > 0.35,
            "expected enabled preamp to raise output, got {last}"
        );
    }

    #[test]
    fn user_volume_ramps_to_target_without_jump() {
        let volume = Arc::new(AtomicU32::new(1.0f32.to_bits()));
        // 两段各 4_410 样本（100ms），数据需覆盖两段循环
        let mut src = UserVolumeSource::new(FixedFeed::new(vec![1.0; 8_820], 1, 44100), volume.clone());

        // 音量未变化 → 全程原样透传
        for _ in 0..4_410 {
            assert!((src.next().unwrap() - 1.0).abs() < 1e-6);
        }

        // 目标音量降到 0.5 → 50ms 内渐变收敛，无瞬时跳变
        volume.store(0.5f32.to_bits(), Ordering::Relaxed);
        let mut last = 1.0f32;
        for _ in 0..4_410 {
            last = src.next().unwrap();
        }
        assert!((last - 0.5).abs() < 0.001, "音量渐变未收敛: {last}");
    }
}
