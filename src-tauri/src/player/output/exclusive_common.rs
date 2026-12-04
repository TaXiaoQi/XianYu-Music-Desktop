// 独占输出公共层：平台无关的音源装配、进度统计与 PCM 编码。
// 由 WASAPI 独占（Windows）与 Core Audio 独占（macOS）两个实现共同复用。

use crate::player::equalizer::{EqualizerHandle, EqualizerSettings};
use crate::player::sound_effect::{SoundEffectHandle, SoundEffectSettings};
use crate::player::types::{SharedProgress, SharedVisualizer};
use rodio::{Decoder, Source};
use std::fs::File;
use std::io::{BufReader, Read};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// 一次独占播放的全部入参（由播放线程构造）。
pub(crate) struct ExclusivePlayRequest {
  pub path: String,
  pub device_name: Option<String>,
  pub volume: f32,
  pub is_playing: bool,
  pub progress: Arc<SharedProgress>,
  pub start_time: Duration,
  pub volume_balance_gain: f32,
  pub equalizer_handle: Arc<EqualizerHandle>,
  pub sound_effect_handle: Arc<SoundEffectHandle>,
  pub user_volume: Arc<AtomicU32>,
  pub dsd_native_passthrough: bool,
  pub bit_perfect: bool,
  /// 无缝管线模式（Core Audio 实现使用；bit_perfect 场景由调用方置 false）。
  /// WASAPI/ALSA 不支持管线重建，字段仅在 macOS 编译。
  #[cfg(target_os = "macos")]
  pub pipeline: bool,
  /// 预拼接/跳静音/交叉淡入淡出等特性参数（管线模式重建链时需要）。
  #[cfg(target_os = "macos")]
  pub features: crate::player::types::PlaybackFeatures,
}

/// 独占会话产出的无缝装备槽：链构建（会话计划/seek 重建）时写入，
/// 运行时线程取走后驱动 PrepareNext 预拼接与 transition 监听。
/// 仅 macOS Core Audio 实现管线（WASAPI/ALSA 走 teardown 重建，无此槽）。
#[cfg(target_os = "macos")]
pub(crate) type ExclusiveRigSlot = Arc<
  std::sync::Mutex<Option<(
    crate::player::source_pipeline::GaplessRig,
    crate::player::loudness::VolumeNormalizerHandle,
  )>>,
>;

/// 播放线程消费的控制命令。
pub(crate) enum ExclusiveControl {
  Seek { time: Duration, is_playing: bool },
  /// 原地换曲（免 teardown 重协商；仅 macOS CoreAudio 实现并消费）。
  #[cfg(target_os = "macos")]
  LoadTrack {
    path: String,
    start_time: Duration,
    is_playing: bool,
  },
  Stop,
  SetVolumeBalance { enabled: bool, target_gain: f32 },
  SetEqualizerSettings { settings: EqualizerSettings },
  SetSoundEffectSettings { settings: SoundEffectSettings },
}

/// LoadTrack 原地换曲请求（喂送线程经共享槽消费；仅 macOS CoreAudio 实现）。
#[cfg(target_os = "macos")]
pub(crate) struct LoadTrackRequest {
  pub path: String,
  pub start_time: Duration,
  pub is_playing: bool,
}

/// 独占输出使用的采样编码。
#[derive(Copy, Clone)]
pub(crate) enum ExclusiveEncoding {
  Float32,
  Int32,
  Int32Valid24,
  Int24,
  Int16,
}

/// 独占播放的解码音源：负责进度统计、可视化喂料与逐帧编码。
pub(crate) struct ExclusiveAudioFeed {
  source: Box<dyn Source<Item = f32> + Send>,
  progress: Arc<SharedProgress>,
  visualizer: Arc<SharedVisualizer>,
  channels: u16,
  frame_energy: f32,
  frame_lane: u16,
  pub(crate) normalizer_handle: crate::player::loudness::VolumeNormalizerHandle,
}

impl ExclusiveAudioFeed {
  /// 打开文件并组装源链；bit-perfect 时只保留限幅器与哑归一化句柄。
  #[allow(clippy::too_many_arguments)]
  pub(crate) fn open(
    path: &str,
    start_time: Duration,
    progress: Arc<SharedProgress>,
    volume_balance_gain: f32,
    equalizer_handle: Arc<EqualizerHandle>,
    sound_effect_handle: Arc<SoundEffectHandle>,
    user_volume: Arc<AtomicU32>,
    bit_perfect: bool,
  ) -> Result<(Self, u32, u16, Option<u8>), String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let reader = BufReader::with_capacity(512 * 1024, file);
    let decoder = Decoder::new(reader).map_err(|error| error.to_string())?;
    let sample_rate = decoder.sample_rate();
    let channels = decoder.channels();

    // DSD 容器不走 PCM 位深探测。
    let lower = path.to_lowercase();
    let preferred_depth = if lower.ends_with(".dsf") || lower.ends_with(".dff") {
      None
    } else {
      probe_source_bit_depth(path)
    };

    let samples_at_target =
      (start_time.as_secs_f64() * sample_rate as f64 * channels as f64).round() as u64;
    progress.sample_rate.store(sample_rate, Ordering::Relaxed);
    progress.channels.store(channels as u32, Ordering::Relaxed);
    progress
      .samples_played
      .store(samples_at_target, Ordering::Relaxed);
    progress.visualizer.reset();

    let decoded = decoder.convert_samples::<f32>().skip_duration(start_time);

    let (source, normalizer_handle) = if bit_perfect {
      let clip_source = crate::player::equalizer::ClipGuardSource::new(decoded);
      let placeholder = crate::player::loudness::GainRamp::new(1.0, sample_rate, 100).get_handle();
      (
        Box::new(clip_source) as Box<dyn Source<Item = f32> + Send>,
        placeholder,
      )
    } else {
      let (normalized, handle) =
        crate::player::loudness::VolumeNormalizer::new(decoded, volume_balance_gain, 100);
      let eq_source = crate::player::equalizer::Equalizer::new(normalized, equalizer_handle);
      let se_source =
        crate::player::sound_effect::SoundEffectSource::new(eq_source, sound_effect_handle);
      let plugin_source = crate::player::plugin_host::wrap(se_source);
      let vol_source = crate::player::equalizer::UserVolumeSource::new(plugin_source, user_volume);
      let clip_source = crate::player::equalizer::ClipGuardSource::new(vol_source);
      (
        Box::new(clip_source) as Box<dyn Source<Item = f32> + Send>,
        handle,
      )
    };

    Ok((
      Self {
        source,
        visualizer: progress.visualizer.clone(),
        progress,
        channels,
        frame_energy: 0.0,
        frame_lane: 0,
        normalizer_handle,
      },
      sample_rate,
      channels,
      preferred_depth,
    ))
  }

  /// 无缝管线模式：链头直接作为音源（绕过 open() 的单文件解码链）。
  /// 进度统计/可视化由 read_frames_into 自行计数，链内无 TimedSource。
  /// 仅 macOS Core Audio 管线路径调用。
  #[cfg(target_os = "macos")]
  pub(crate) fn from_chain_parts(
    head: crate::player::source_pipeline::GaplessChainHead,
    normalizer_handle: crate::player::loudness::VolumeNormalizerHandle,
    channels: u16,
    progress: Arc<SharedProgress>,
  ) -> Self {
    Self {
      source: head,
      visualizer: progress.visualizer.clone(),
      progress,
      channels,
      frame_energy: 0.0,
      frame_lane: 0,
      normalizer_handle,
    }
  }

  /// 读取 frame_count 帧并按目标编码写入缓冲；返回音源是否已耗尽。
  pub(crate) fn read_frames_into(
    &mut self,
    frame_count: usize,
    encoding: ExclusiveEncoding,
    output: &mut Vec<u8>,
  ) -> bool {
    let mut ended = false;
    output.clear();

    for _ in 0..frame_count {
      for _ in 0..self.channels {
        let sample = match self.source.next() {
          Some(sample) => {
            self.progress.samples_played.fetch_add(1, Ordering::Relaxed);
            self.frame_energy += sample;
            self.frame_lane += 1;

            if self.frame_lane >= self.channels {
              self
                .visualizer
                .push_sample(self.frame_energy / self.frame_lane as f32);
              self.frame_energy = 0.0;
              self.frame_lane = 0;
            }

            sample
          }
          None => {
            ended = true;
            0.0
          }
        };

        encode_sample_into(output, sample, encoding);
      }
    }

    ended
  }
}

/// 位置越过 B 点时返回 A 点目标秒数；未启用/未越过返回 None。
/// DoP 直通路径不检测（DSD 流不支持 AB 循环）。
pub(crate) fn ab_loop_target(progress: &Arc<SharedProgress>) -> Option<f64> {
  let (a_secs, b_secs) = progress.ab_loop.secs()?;
  let rate = progress.sample_rate.load(Ordering::Relaxed);
  let lanes = progress.channels.load(Ordering::Relaxed);
  if rate == 0 || lanes == 0 {
    return None;
  }
  let per_second = rate as f64 * lanes as f64;
  let b_samples = (b_secs * per_second).round() as u64;
  let played = progress.samples_played.load(Ordering::Relaxed);
  let skipped = progress.skipped_samples.load(Ordering::Relaxed);
  (played + skipped >= b_samples).then_some(a_secs)
}

/// 把 f32 采样编码为目标格式的小端字节序列。
pub(crate) fn encode_sample_into(output: &mut Vec<u8>, sample: f32, encoding: ExclusiveEncoding) {
  let sample = sample.clamp(-1.0, 1.0);

  match encoding {
    ExclusiveEncoding::Float32 => output.extend_from_slice(&sample.to_le_bytes()),
    ExclusiveEncoding::Int32 => {
      let value = (sample * i32::MAX as f32).round() as i32;
      output.extend_from_slice(&value.to_le_bytes());
    }
    // 24bit 有效数据左对齐在 32bit 容器内。
    ExclusiveEncoding::Int32Valid24 => {
      let value = ((sample * 8_388_607.0).round() as i32) << 8;
      output.extend_from_slice(&value.to_le_bytes());
    }
    ExclusiveEncoding::Int24 => {
      let value = (sample * 8_388_607.0).round() as i32;
      output.extend_from_slice(&value.to_le_bytes()[..3]);
    }
    ExclusiveEncoding::Int16 => {
      // TPDF 抖动：两个均匀随机数叠加为三角分布（峰峰 2 LSB），
      // 消除低电平量化失真；满幅 ±1.0 需 clamp 防溢出。
      let dither = tpdf_dither();
      let value = ((sample * i16::MAX as f32 + dither).round() as i32)
        .clamp(i16::MIN as i32, i16::MAX as i32) as i16;
      output.extend_from_slice(&value.to_le_bytes());
    }
  }
}

/// 线程本地 xorshift32；两次均匀采样求和得 [-1, 1) 三角分布（单位 LSB）。
fn tpdf_dither() -> f32 {
  use std::cell::Cell;
  thread_local! {
    static RNG: Cell<u32> = const { Cell::new(0x9E37_79B9) };
  }
  fn next_uniform() -> f32 {
    RNG.with(|r| {
      let mut x = r.get();
      x ^= x << 13;
      x ^= x >> 17;
      x ^= x << 5;
      r.set(x);
      (x >> 8) as f32 / 16_777_216.0
    })
  }
  next_uniform() + next_uniform() - 1.0
}

/// 轻量探测音源采样率/声道（LoadTrack 免重协商的格式一致性核对）。
/// 只开解码器读元数据，不触碰进度共享状态。仅 macOS CoreAudio 实现。
#[cfg(target_os = "macos")]
pub(crate) fn inspect_source_format(path: &str) -> Option<(u32, u16)> {
  let file = File::open(path).ok()?;
  let reader = BufReader::with_capacity(64 * 1024, file);
  let decoder = Decoder::new(reader).ok()?;
  Some((decoder.sample_rate(), decoder.channels()))
}

/// 从文件头探测 PCM 位深（FLAC STREAMINFO / WAVE fmt / AIFF COMM）。
pub(crate) fn probe_source_bit_depth(path: &str) -> Option<u8> {  let mut file = File::open(path).ok()?;
  let mut head = [0u8; 64];
  let read_len = file.read(&mut head).ok()?;
  let head = &head[..read_len];
  if head.len() < 12 {
    return None;
  }

  // FLAC：STREAMINFO 的采样率/声道/位深打包字段，位深在 48bit 区域的第 24-28 位。
  if head.starts_with(b"fLaC") {
    if head.len() < 18 {
      return None;
    }
    let mut packed = 0u64;
    for &byte in &head[12..18] {
      packed = (packed << 8) | byte as u64;
    }
    return Some(((packed >> 23) & 0x1F) as u8 + 1);
  }

  // RIFF WAVE：遍历 chunk 找 "fmt "，wBitsPerSample 位于 fmt 数据偏移 14（小端）。
  if head.starts_with(b"RIFF") && &head[8..12] == b"WAVE" {
    return find_chunk_bits(head, b"fmt ", 14, false).map(|bits| bits as u8);
  }

  // AIFF：遍历 chunk 找 "COMM"，sampleSize 位于 COMM 数据偏移 8（大端）。
  if head.starts_with(b"FORM") && &head[8..12] == b"AIFF" {
    return find_chunk_bits(head, b"COMM", 8, true).map(|bits| bits as u8);
  }

  None
}

/// 通用 chunk 遍历：定位 chunk_id 并按指定偏移/字节序读取 16bit 位深字段。
pub(crate) fn find_chunk_bits(
  head: &[u8],
  chunk_id: &[u8; 4],
  field_offset: usize,
  big_endian: bool,
) -> Option<u16> {
  let mut offset = 12usize;
  while offset + 8 <= head.len() {
    if &head[offset..offset + 4] == chunk_id {
      let data = offset + 8;
      if data + field_offset + 2 <= head.len() {
        let raw = [head[data + field_offset], head[data + field_offset + 1]];
        return Some(if big_endian {
          u16::from_be_bytes(raw)
        } else {
          u16::from_le_bytes(raw)
        });
      }
      return None;
    }
    // chunk 长度字段与内容同字节序；RIFF/AIFF 均按 2 字节对齐补齐。
    let size_bytes = [
      head[offset + 4],
      head[offset + 5],
      head[offset + 6],
      head[offset + 7],
    ];
    let size = if big_endian {
      u32::from_be_bytes(size_bytes)
    } else {
      u32::from_le_bytes(size_bytes)
    } as usize;
    offset += 8 + size + (size & 1);
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::sync::atomic::{AtomicBool, AtomicU64};

  #[test]
  fn int32_valid24_samples_are_left_aligned_in_32_bit_container() {
    let mut output = Vec::new();

    encode_sample_into(&mut output, 0.5, ExclusiveEncoding::Int32Valid24);

    assert_eq!(output, vec![0x00, 0x00, 0x00, 0x40]);
  }

  /// Int16 TPDF 抖动：满幅 ±1.0 不得溢出 i16；抖动使同一样本产生有限扰动。
  #[test]
  fn int16_dither_clamps_at_full_scale() {
    for sample in [-1.0f32, 1.0, -0.9999, 0.9999] {
      let mut seen = std::collections::HashSet::new();
      for _ in 0..256 {
        let mut output = Vec::new();
        encode_sample_into(&mut output, sample, ExclusiveEncoding::Int16);
        assert_eq!(output.len(), 2);
        let value = i16::from_le_bytes([output[0], output[1]]);
        assert!(value >= i16::MIN && value <= i16::MAX, "overflow: {value}");
        seen.insert(value);
      }
      // 中间电平样本应因抖动产生多种量化结果（dither 生效的直接证据）。
      if sample.abs() < 1.0 {
        assert!(seen.len() > 1, "dither produced only one quantized value");
      }
    }
  }

  /// from_chain_parts：合成源经 read_frames_into 喂送，断言样本计数、
  /// 耗尽标志与进度推进（独占无缝管线音源装配的核心契约）。
  /// from_chain_parts 仅 macOS 管线路径使用，测试随实现平台门控。
  #[cfg(target_os = "macos")]
  #[test]
  fn from_chain_feeds_samples_and_reports_ended() {
    use rodio::Source;

    struct Fixed(Vec<f32>, usize);
    impl Iterator for Fixed {
      type Item = f32;
      fn next(&mut self) -> Option<f32> {
        if self.1 < self.0.len() {
          let v = self.0[self.1];
          self.1 += 1;
          Some(v)
        } else {
          None
        }
      }
    }
    impl Source for Fixed {
      fn channels(&self) -> u16 {
        2
      }
      fn sample_rate(&self) -> u32 {
        44100
      }
      fn current_frame_len(&self) -> Option<usize> {
        None
      }
      fn total_duration(&self) -> Option<std::time::Duration> {
        None
      }
    }

    let progress = Arc::new(SharedProgress {
      is_playing: Arc::new(AtomicBool::new(false)),
      total_duration_secs: Arc::new(AtomicU64::default()),
      buffered: Arc::new(crate::player::types::BufferedMonitor::new()),
      start_failed_reason: Arc::new(std::sync::Mutex::new(None)),
      start_failed: Arc::new(AtomicBool::new(false)),
      visualizer: Arc::new(crate::player::types::SharedVisualizer::new()),
      channels: Arc::new(AtomicU32::from(2)),
      sample_rate: Arc::new(AtomicU32::from(44100)),
      samples_played: Arc::new(AtomicU64::default()),
      skipped_samples: Arc::new(AtomicU64::default()),
      ab_loop: Arc::new(crate::player::ab_loop::AbLoopState::new()),
    });
    let placeholder = crate::player::loudness::GainRamp::new(1.0, 44100, 100).get_handle();
    let mut feed = ExclusiveAudioFeed::from_chain_parts(
      Box::new(Fixed(vec![0.5, -0.5, 0.25, -0.25, 0.1], 0)),
      placeholder,
      2,
      progress.clone(),
    );

    let mut output = Vec::new();
    let ended = feed.read_frames_into(2, ExclusiveEncoding::Int16, &mut output);
    assert!(!ended, "未读尽不报耗尽");
    assert_eq!(progress.samples_played.load(Ordering::Relaxed), 4);
    assert_eq!(output.len(), 2 * 2 * 2);

    let ended = feed.read_frames_into(2, ExclusiveEncoding::Int16, &mut output);
    assert!(ended, "读尽后报耗尽（尾部补零）");
    // 仅真实样本计入进度：源 5 个样本（第 5 个在本轮），补零不计
    assert_eq!(progress.samples_played.load(Ordering::Relaxed), 5);
  }
}
