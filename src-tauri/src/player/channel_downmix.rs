//! 多声道 → 立体声下混（桌面端 rodio Source 包装层）。
//!
//! 帧级混音逻辑（downmix_frame，ITU-R BS.775 系数）统一在共享 core
//! （xianyu_core::player::channel_downmix），端侧仅 re-export；rodio 不做
//! 声道下混，>2 声道流（如伪 6ch「全景声」FLAC）硬灌立体声输出设备会直接
//! 爆音，此包装在样本层按帧混成立体声后放行。

use std::time::Duration;

use rodio::Source;

pub use xianyu_core::player::channel_downmix::downmix_frame;

/// 把 >2 声道的 f32 交错流逐帧下混为立体声。
pub struct DownmixSource<S> {
    inner: S,
    input_channels: u16,
    frame: Vec<f32>,
    pending: [Option<f32>; 2],
}

impl<S> DownmixSource<S> {
    pub fn new(inner: S, input_channels: u16) -> Self {
        let input_channels = input_channels.max(2);
        Self {
            inner,
            input_channels,
            frame: Vec::with_capacity(input_channels as usize),
            pending: [None, None],
        }
    }
}

impl<S> Iterator for DownmixSource<S>
where
    S: Iterator<Item = f32>,
{
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        loop {
            if let Some(v) = self.pending[0].take() {
                return Some(v);
            }
            if let Some(v) = self.pending[1].take() {
                return Some(v);
            }
            while self.frame.len() < self.input_channels as usize {
                match self.inner.next() {
                    Some(s) => self.frame.push(s),
                    // 末尾残帧不完整，丢弃
                    None => return None,
                }
            }
            let (l, r) = downmix_frame(&self.frame);
            self.frame.clear();
            self.pending = [Some(l), Some(r)];
        }
    }
}

impl<S> Source for DownmixSource<S>
where
    S: Source<Item = f32>,
{
    fn current_frame_len(&self) -> Option<usize> {
        let pending = self.pending.iter().filter(|p| p.is_some()).count();
        Some(if pending > 0 { pending } else { 2 })
    }

    fn channels(&self) -> u16 {
        2
    }

    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_interleaves_frames_in_order() {
        struct SixCh(Vec<f32>);
        impl Iterator for SixCh {
            type Item = f32;
            fn next(&mut self) -> Option<f32> {
                if self.0.is_empty() {
                    None
                } else {
                    Some(self.0.remove(0))
                }
            }
        }
        impl Source for SixCh {
            fn current_frame_len(&self) -> Option<usize> {
                Some(self.0.len())
            }
            fn channels(&self) -> u16 {
                6
            }
            fn sample_rate(&self) -> u32 {
                44100
            }
            fn total_duration(&self) -> Option<std::time::Duration> {
                None
            }
        }

        // 两个 6ch 帧：帧1 = 1..6，帧2 = 0.1..0.6
        let mut samples = Vec::new();
        for base in [0.0f32, 0.1] {
            for i in 0..6u32 {
                samples.push(base + i as f32 * 0.1);
            }
        }
        let mut dm = DownmixSource::new(SixCh(samples), 6);
        let mut out = Vec::new();
        while let Some(v) = dm.next() {
            out.push(v);
        }
        // 12 输入样本 = 2 个 6ch 帧 → 输出 2 个立体声帧 = 4 样本
        assert_eq!(out.len(), 4);
        // 顺序应为 [L1, R1, L2, R2]
        assert!(out[0] < out[1]); // L < R
        assert_eq!(dm.channels(), 2);
        assert_eq!(dm.sample_rate(), 44100);
    }
}
