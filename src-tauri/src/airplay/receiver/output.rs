//! 按采样时钟节拍消耗样本 FIFO 的 rodio Source（AirPlay 接收端输出）。
//!
//! 节拍策略：以首个样本落地为锚点，按 44100Hz 推进消费；FIFO 空则短睡等数据
//! （网络抖动），领先锚点则短暂让出（解耦推流端时钟漂移）。音量由 Source 内
//! 乘系数实现（SET_PARAMETER volume dB → 线性增益）。

use super::ReceiverShared;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// 输出 Source：rodio 侧消费 44100Hz/2ch/i16 交织流。
pub struct ReceiverSource {
    shared: Arc<ReceiverShared>,
    /// 播放引擎存活标记（Drop/停止时置位）。
    alive: Arc<AtomicBool>,
    anchor: Option<Instant>,
    frames_consumed: u64,
    /// 停止标记（与 shared.stop 分离：output 线程独立退避）。
    stop: Arc<AtomicBool>,
    /// 上一增益（音量平滑跳变）。
    last_gain: f32,
}

impl ReceiverSource {
    pub fn spawn_output(shared: Arc<ReceiverShared>, stop: Arc<AtomicBool>) -> Self {
        Self {
            shared,
            alive: Arc::new(AtomicBool::new(true)),
            anchor: None,
            frames_consumed: 0,
            stop,
            last_gain: 1.0,
        }
    }

    pub fn alive(&self) -> Arc<AtomicBool> {
        self.alive.clone()
    }

    fn volume_gain(&self) -> f32 {
        let percent = self.shared.volume_percent.load(Ordering::Relaxed) as f32;
        // AirPlay 语义 -30..0 dB 线性映射（0% = -30dB，100% = 0dB）
        let db = -30.0 + (percent / 100.0) * 30.0;
        10.0_f32.powf(db / 20.0)
    }
}

impl Drop for ReceiverSource {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Relaxed);
    }
}

impl rodio::Source for ReceiverSource {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        2
    }
    fn sample_rate(&self) -> u32 {
        44_100
    }
    fn total_duration(&self) -> Option<std::time::Duration> {
        None
    }
}

impl Iterator for ReceiverSource {
    type Item = i16;

    fn next(&mut self) -> Option<i16> {
        loop {
            if self.stop.load(Ordering::Relaxed) || self.shared.stop.load(Ordering::Relaxed) {
                return None;
            }
            let mut fifo = self
                .shared
                .fifo
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(sample) = fifo.pop_front() {
                if self.anchor.is_none() {
                    self.anchor = Some(Instant::now());
                }
                self.frames_consumed += 1;
                let gain = self.volume_gain();
                self.last_gain = gain;
                return Some((sample as f32 * gain).clamp(-32767.0, 32767.0) as i16);
            }
            drop(fifo);

            // FIFO 空：若未起播则等待网络流；起播后按锚点节拍补齐
            if !self.shared.playing.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_millis(20));
                continue;
            }
            // 领先锚点过多时等待到节拍（防追帧空转）
            if let Some(anchor) = self.anchor {
                let elapsed_frames =
                    (anchor.elapsed().as_secs_f64() * 44_100.0) as u64;
                if self.frames_consumed >= elapsed_frames {
                    let ahead_secs = (self.frames_consumed - elapsed_frames) as f64 / 44_100.0;
                    std::thread::sleep(std::time::Duration::from_secs_f64(ahead_secs.min(0.01)));
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }
}

/// 消费 FIFO 的便捷采样帧读取（output 线程 rodio Sink 直接用 ReceiverSource，
/// 本方法供测试/非 rodio 通路）。
pub fn take_frames(
    fifo: &Mutex<VecDeque<i16>>,
    frames: usize,
) -> Vec<i16> {
    let mut guard = fifo.lock().unwrap_or_else(|e| e.into_inner());
    let take = (frames * 2).min(guard.len());
    guard.drain(..take).collect()
}
