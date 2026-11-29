// AB 循环：循环区间状态与共享链包装源。
// 区间以原曲时间轴秒数存储（与 UI/进度事件同刻度）；共享链由包装源在音频
// 拉取路径上检测回跳，独占链由各后端播放循环检测后整体重建音源。
// 无缝拼接切到下一首时循环自动作废（包装源捕获拼接序号比对）。

use crate::player::queue_producer::TransitionState;
use crate::player::types::SharedProgress;
use rodio::Source;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// AB 循环运行期状态：挂在 SharedProgress 上，命令层/播放线程/音频链共享。
pub struct AbLoopState { // AbLoopState
  pub enabled: AtomicBool, // 循环是否生效
  pub a_bits: AtomicU64,   // A 点（f64 秒位模式）
  pub b_bits: AtomicU64,   // B 点（f64 秒位模式）
  pub wraps: AtomicU64,    // 回跳次数：进度广播据此发 playback:ab-looped
}

impl AbLoopState {
  pub fn new() -> Self { // new
    Self {
      enabled: AtomicBool::new(false),
      a_bits: AtomicU64::new(0),
      b_bits: AtomicU64::new(0),
      wraps: AtomicU64::new(0),
    }
  }

  /// 设置循环区间；b 必须大于 a，否则忽略（防止空转）。
  pub fn set(&self, a_secs: f64, b_secs: f64) { // set
    if !(a_secs.is_finite() && b_secs.is_finite()) || a_secs < 0.0 || b_secs <= a_secs {
      return;
    }
    self.a_bits.store(a_secs.to_bits(), Ordering::Relaxed);
    self.b_bits.store(b_secs.to_bits(), Ordering::Relaxed);
    self.enabled.store(true, Ordering::Relaxed);
  }

  pub fn clear(&self) { // clear
    self.enabled.store(false, Ordering::Relaxed);
  }

  /// 生效时返回 (a, b) 秒；未启用返回 None。
  pub fn secs(&self) -> Option<(f64, f64)> { // secs
    if !self.enabled.load(Ordering::Relaxed) {
      return None;
    }
    Some((
      f64::from_bits(self.a_bits.load(Ordering::Relaxed)),
      f64::from_bits(self.b_bits.load(Ordering::Relaxed)),
    ))
  }
}

impl Default for AbLoopState {
  fn default() -> Self {
    Self::new()
  }
}

/// 共享链的 AB 循环包装源：位置越过 B 点即原地 seek 回 A 点。
/// 只读进度计数、只在回跳时写回——正常播放路径除一次原子读外零开销。
pub struct AbLoopSource<S> { // AbLoopSource
  inner: S,                                 // 被包装的下游链
  state: Arc<AbLoopState>,                  // 循环区间状态
  progress: Arc<SharedProgress>,            // 进度快照（样本计数/采样率/声道）
  transition_seq: u64,                      // 构造时的拼接序号：变化即 AB 作废
  transition: Arc<TransitionState>,         // 拼接状态（比对序号用）
}

impl<S> AbLoopSource<S>
where
  S: Source<Item = f32>,
{
  pub fn new(
    inner: S,
    state: Arc<AbLoopState>,
    progress: Arc<SharedProgress>,
    transition: Arc<TransitionState>,
  ) -> Self { // new
    let transition_seq = transition.seq.load(Ordering::Relaxed);
    Self {
      inner,
      state,
      progress,
      transition,
      transition_seq,
    }
  }

  /// 检测位置越过 B 点并回跳到 A 点。
  fn maybe_wrap(&mut self) { // maybe_wrap
    if !self.state.enabled.load(Ordering::Relaxed) {
      return;
    }
    // 已无缝拼接到下一首：AB 区间属于上一首，直接作废不再回跳。
    if self.transition.seq.load(Ordering::Relaxed) != self.transition_seq {
      return;
    }
    let rate = self.progress.sample_rate.load(Ordering::Relaxed);
    let lanes = self.progress.channels.load(Ordering::Relaxed);
    if rate == 0 || lanes == 0 {
      return;
    }
    let Some((a_secs, b_secs)) = self.state.secs() else {
      return;
    };
    let per_second = rate as f64 * lanes as f64;
    let b_samples = (b_secs * per_second).round() as u64;
    let played = self.progress.samples_played.load(Ordering::Relaxed);
    let skipped = self.progress.skipped_samples.load(Ordering::Relaxed);
    if played + skipped < b_samples {
      return;
    }

    // 原地 seek 回 A 点（与用户 seek 的原地路径同刻度：计数重锚定到 A）。
    if self
      .inner
      .try_seek(Duration::from_secs_f64(a_secs))
      .is_ok()
    {
      let a_samples = (a_secs * per_second).round() as u64;
      self
        .progress
        .samples_played
        .store(a_samples, Ordering::Relaxed);
      self.progress.skipped_samples.store(0, Ordering::Relaxed);
      self.state.wraps.fetch_add(1, Ordering::Relaxed);
    } else {
      // 原地 seek 被拒绝（如网络源缓冲缺失）：禁用循环，避免每个样本重试。
      self.state.clear();
    }
  }
}

impl<S> Iterator for AbLoopSource<S>
where
  S: Source<Item = f32>,
{
  type Item = f32;

  fn next(&mut self) -> Option<f32> {
    self.maybe_wrap();
    self.inner.next()
  }
}

impl<S> Source for AbLoopSource<S>
where
  S: Source<Item = f32>,
{
  fn channels(&self) -> u16 {
    self.inner.channels()
  }
  fn sample_rate(&self) -> u32 {
    self.inner.sample_rate()
  }
  fn current_frame_len(&self) -> Option<usize> {
    self.inner.current_frame_len()
  }
  fn total_duration(&self) -> Option<Duration> {
    self.inner.total_duration()
  }
  fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
    self.inner.try_seek(pos)
  }
}

#[cfg(test)]
mod tests { // tests
  use super::*;
  use rodio::source::SeekError;
  use std::sync::atomic::{AtomicU32, AtomicU64};

  /// 固定时长假源：计数样本并支持原地 seek（模拟解码链）。
  struct FakeSource {
    remaining: u64,
    rate: u32,
    channels: u16,
  }

  impl Iterator for FakeSource {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
      if self.remaining == 0 {
        return None;
      }
      self.remaining -= 1;
      Some(0.0)
    }
  }

  impl Source for FakeSource {
    fn channels(&self) -> u16 {
      self.channels
    }
    fn sample_rate(&self) -> u32 {
      self.rate
    }
    fn current_frame_len(&self) -> Option<usize> {
      usize::try_from(self.remaining).ok().filter(|n| *n > 0)
    }
    fn total_duration(&self) -> Option<Duration> {
      None
    }
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
      let target = (pos.as_secs_f64() * self.rate as f64 * self.channels as f64).round() as u64;
      self.remaining = self.remaining.saturating_add(target);
      Ok(())
    }
  }

  fn fixture() -> (
    Arc<AbLoopState>,
    Arc<SharedProgress>,
    Arc<TransitionState>,
  ) {
    let progress = Arc::new(SharedProgress {
      is_playing: Arc::new(AtomicBool::new(false)),
      total_duration_secs: Arc::new(AtomicU64::default()),
      buffered: Arc::new(crate::player::types::BufferedMonitor::new()),
      start_failed_reason: Arc::new(std::sync::Mutex::new(None)),
      start_failed: Arc::new(AtomicBool::new(false)),
      visualizer: Arc::new(crate::player::types::SharedVisualizer::new()),
      channels: Arc::new(AtomicU32::from(2)),
      sample_rate: Arc::new(AtomicU32::from(10)),
      samples_played: Arc::new(AtomicU64::default()),
      skipped_samples: Arc::new(AtomicU64::default()),
      ab_loop: Arc::new(AbLoopState::new()),
    });
    (Arc::new(AbLoopState::new()), progress, Arc::new(TransitionState::new()))
  }

  #[test]
  fn wraps_back_to_a_once_position_reaches_b() {
    let (state, progress, transition) = fixture();
    // 10Hz × 2 声道：1 秒 = 20 样本。B 点 2 秒 = 40 样本。
    state.set(0.5, 2.0);
    let source = FakeSource { remaining: 1000, rate: 10, channels: 2 };
    let mut wrapped = AbLoopSource::new(source, state.clone(), progress.clone(), transition);

    // 播到 2.5 秒（50 样本）：应触发一次回跳到 0.5 秒。
    progress.samples_played.store(50, Ordering::Relaxed);
    let _ = wrapped.by_ref().take(1).count();

    assert_eq!(state.wraps.load(Ordering::Relaxed), 1);
    assert_eq!(progress.samples_played.load(Ordering::Relaxed), 10);
    assert_eq!(progress.skipped_samples.load(Ordering::Relaxed), 0);
  }

  #[test]
  fn disabled_state_never_wraps() {
    let (state, progress, transition) = fixture();
    let source = FakeSource { remaining: 1000, rate: 10, channels: 2 };
    let mut wrapped = AbLoopSource::new(source, state.clone(), progress.clone(), transition);

    progress.samples_played.store(500, Ordering::Relaxed);
    let _ = wrapped.by_ref().take(10).count();

    assert_eq!(state.wraps.load(Ordering::Relaxed), 0);
    assert_eq!(progress.samples_played.load(Ordering::Relaxed), 500);
  }

  #[test]
  fn splice_transition_disables_wrapping() {
    let (state, progress, transition) = fixture();
    state.set(0.5, 2.0);
    let source = FakeSource { remaining: 1000, rate: 10, channels: 2 };
    let mut wrapped = AbLoopSource::new(source, state.clone(), progress.clone(), transition.clone());

    // 模拟无缝拼接：序号推进，AB 区间随旧曲作废。
    transition.seq.fetch_add(1, Ordering::Relaxed);
    progress.samples_played.store(500, Ordering::Relaxed);
    let _ = wrapped.by_ref().take(10).count();

    assert_eq!(state.wraps.load(Ordering::Relaxed), 0);
  }

  #[test]
  fn set_rejects_invalid_ranges() {
    let state = AbLoopState::new();
    state.set(1.0, 1.0);
    state.set(2.0, 1.0);
    state.set(f64::NAN, 3.0);
    assert!(!state.enabled.load(Ordering::Relaxed));

    state.set(1.0, 2.0);
    assert!(state.enabled.load(Ordering::Relaxed));
    let (a, b) = state.secs().unwrap();
    assert_eq!((a, b), (1.0, 2.0));
  }
}
