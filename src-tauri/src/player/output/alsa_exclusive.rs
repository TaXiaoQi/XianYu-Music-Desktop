// ALSA 独占后端（Linux）：直开 hw: 设备做 bit-perfect 输出，绕过 dmix/PulseAudio/
// PipeWire 的混音与重采样。与 WASAPI 独占（Windows）/ Core Audio hog mode（macOS）
// 共用 exclusive_common 的音源装配层（解码/EQ/音效/进度统计），行为面与其对齐。
//
// 冻结行为：采样率/声道按源精确协商（失败即报错回落共享模式，不做重采样）；
// 位深优先按文件头探测值协商，失败逐级降档；seek 重建音源失败时保留当前播放；
// DoP/DSD 原生直通不在 Linux 实现（DSD 容器按 PCM 解码输出）。

use crate::player::equalizer::EqualizerSettings;
use crate::player::output::OutputError;
use crate::player::sound_effect::SoundEffectSettings;
use super::exclusive_common::{
    ExclusiveAudioFeed, ExclusiveControl, ExclusiveEncoding, ExclusivePlayRequest,
};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel, sync_channel};
use std::thread::{JoinHandle, self};
use std::time::Duration;

use alsa::pcm::{Access, Format, Frames, HwParams, IO, PCM, SwParams};
use alsa::{Direction, ValueOr};

/// 初始化握手的超时秒数（与 WASAPI 独占一致）。
const STARTUP_HANDSHAKE_SECS: u64 = 3;
/// 周期目标（帧数）：约 1024 帧 ≈ 20ms @48kHz。
const PERIOD_TARGET_FRAMES: Frames = 1024;
/// 缓冲长度 = 周期 × 该倍数。
const BUFFER_PERIOD_FACTOR: Frames = 4;

// ---------------------------------------------------------------------------
// 对外控制面
// ---------------------------------------------------------------------------

/// 独占播放会话：命令通道 + 结果通道 + 后台线程句柄。
pub(crate) struct AlsaExclusivePlayback {
  tx: Sender<ExclusiveControl>,
  result_rx: Receiver<Result<(), String>>,
  join_handle: Option<JoinHandle<()>>,
  active_device_name: String,
}

impl AlsaExclusivePlayback {
  /// 启动独占播放线程并等待初始化握手（3 秒超时）。
  pub(crate) fn start(request: ExclusivePlayRequest) -> Result<Self, OutputError> {
    let (control_tx, control_rx) = channel::<ExclusiveControl>();
    let (init_tx, init_rx) = sync_channel::<Result<String, String>>(1);
    let (result_tx, result_rx) = channel::<Result<(), String>>();

    let join_handle = thread::spawn(move || {
      let outcome = run_alsa_playback(request, control_rx, init_tx);
      if let Err(error) = &outcome {
        eprintln!("ALSA exclusive playback failed: {error}");
      }
      let _ = result_tx.send(outcome);
    });

    match init_rx.recv_timeout(Duration::from_secs(STARTUP_HANDSHAKE_SECS)) {
      Ok(Ok(active_device_name)) => Ok(Self {
        tx: control_tx,
        result_rx,
        join_handle: Some(join_handle),
        active_device_name,
      }),
      Ok(Err(error)) => {
        let _ = control_tx.send(ExclusiveControl::Stop);
        let _ = join_handle.join();
        Err(OutputError::Exclusive(error))
      }
      Err(RecvTimeoutError::Timeout) => {
        let _ = control_tx.send(ExclusiveControl::Stop);
        Err(OutputError::Exclusive(format!(
          "ALSA exclusive initialization timed out after {STARTUP_HANDSHAKE_SECS} seconds"
        )))
      }
      Err(RecvTimeoutError::Disconnected) => {
        let _ = join_handle.join();
        Err(OutputError::Exclusive(
          "ALSA exclusive initialization thread disconnected".to_string(),
        ))
      }
    }
  }

  pub(crate) fn active_device_name(&self) -> &str {
    &self.active_device_name
  }

  pub(crate) fn seek(&self, time: Duration, is_playing: bool) {
    let _ = self.tx.send(ExclusiveControl::Seek { time, is_playing });
  }

  pub(crate) fn set_volume_balance(&self, enabled: bool, target_gain: f32) {
    let _ = self.tx.send(ExclusiveControl::SetVolumeBalance {
      enabled,
      target_gain,
    });
  }

  pub(crate) fn set_equalizer_settings(&self, settings: EqualizerSettings) {
    let _ = self.tx.send(ExclusiveControl::SetEqualizerSettings { settings });
  }

  pub(crate) fn set_sound_effect_settings(&self, settings: SoundEffectSettings) {
    let _ = self
      .tx
      .send(ExclusiveControl::SetSoundEffectSettings { settings });
  }

  /// 请求停止并等待线程退出。
  pub(crate) fn stop(&mut self) {
    let _ = self.tx.send(ExclusiveControl::Stop);
    if let Some(join_handle) = self.join_handle.take() {
      let _ = join_handle.join();
    }
  }

  /// 非阻塞探测播放线程是否已结束（Err 表示异常退出）。
  pub(crate) fn try_finished(&self) -> Option<Result<(), String>> {
    match self.result_rx.try_recv() {
      Ok(result) => Some(result),
      Err(TryRecvError::Empty) => None,
      Err(TryRecvError::Disconnected) => Some(Err(
        "ALSA exclusive playback thread disconnected".to_string(),
      )),
    }
  }
}

impl Drop for AlsaExclusivePlayback {
  fn drop(&mut self) {
    self.stop();
  }
}

// ---------------------------------------------------------------------------
// 设备解析与枚举
// ---------------------------------------------------------------------------

/// 独占输出的 ALSA 设备：hw 直通名与展示名。
pub(crate) struct AlsaDeviceSpec {
  pub hw_name: String, // 如 "hw:0,0" / "hw:CARD=X,DEV=0"
  pub label: String,   // 展示名（卡片长名或 hw 名本身）
}

/// 枚举所有带可用回放 PCM 的声卡（hw 直通设备）。
pub(crate) fn enumerate_hw_playback_devices() -> Vec<AlsaDeviceSpec> {
  let mut devices = Vec::new();
  for card in alsa::card::Iter::new() {
    let Ok(card) = card else { continue };
    let index = card.get_index();
    let label = card
      .get_longname()
      .unwrap_or_else(|_| card.get_name().unwrap_or_else(|_| format!("Card {index}")));
    let hw_name = format!("hw:{index},0");
    // 只保留能以回放模式打开的卡片（纯采集卡等跳过）
    if let Ok(pcm) = PCM::open(
      &*std::ffi::CString::new(hw_name.as_str()).unwrap_or_default(),
      Direction::Playback,
      false,
    ) {
      drop(pcm);
      devices.push(AlsaDeviceSpec { hw_name, label });
    }
  }
  devices
}

/// 把用户选择的设备名解析成 hw 直通设备；未选择时取第一块可用声卡。
pub(crate) fn resolve_hw_device(device_name: Option<&str>) -> Result<AlsaDeviceSpec, String> {
  let devices = enumerate_hw_playback_devices();
  if devices.is_empty() {
    return Err("No ALSA hardware playback device found".to_string());
  }

  let Some(name) = device_name.filter(|name| !name.is_empty() && name != "default") else {
    return Ok(devices.remove(0));
  };

  if name.starts_with("hw:") {
    return Ok(AlsaDeviceSpec {
      hw_name: name.to_string(),
      label: name.to_string(),
    });
  }

  // cpal 列出的设备名与 ALSA 卡片名对不上号时按子串模糊匹配
  let lower = name.to_lowercase();
  devices
    .into_iter()
    .find(|spec| spec.label.to_lowercase().contains(&lower) || lower.contains(&spec.label.to_lowercase()))
    .ok_or_else(|| format!("ALSA device not found for exclusive output: {name}"))
}

// ---------------------------------------------------------------------------
// 格式协商
// ---------------------------------------------------------------------------

/// 位深候选：(编码, ALSA 采样格式)。32bit 容器承载 24bit 有效数据是高解析设备通行做法。
fn encoding_candidates(preferred_depth: Option<u8>) -> Vec<(ExclusiveEncoding, Format)> {
  let s16 = (ExclusiveEncoding::Int16, Format::s16());
  let s32 = (ExclusiveEncoding::Int32Valid24, Format::s32());
  let float = (ExclusiveEncoding::Float32, Format::float());
  match preferred_depth {
    Some(16) => vec![s16, s32, float],
    // 24/32bit 与未知位深（DSD 容器转码）一律先试 32bit 容器
    _ => vec![s32, s16, float],
  }
}

/// 协商成功后的输出会话计划。
struct NegotiatedPlan {
  encoding: ExclusiveEncoding,
  period_frames: usize,
  buffer_frames: Frames,
  bytes_per_frame: usize,
}

/// 打开 hw 设备并精确协商采样率/声道/位深（bit-perfect 语义）。
fn open_hw_pcm(
  spec: &AlsaDeviceSpec,
  sample_rate: u32,
  channels: u16,
  preferred_depth: Option<u8>,
) -> Result<(PCM, NegotiatedPlan), String> {
  let cstr = std::ffi::CString::new(spec.hw_name.as_str())
    .map_err(|_| format!("Invalid ALSA device name: {}", spec.hw_name))?;
  let pcm = PCM::open(&cstr, Direction::Playback, false)
    .map_err(|error| format!("Failed to open {} exclusively: {error}", spec.hw_name))?;

  let candidates = encoding_candidates(preferred_depth);
  let mut negotiated: Option<((ExclusiveEncoding, Format), Frames, Frames)> = None;
  let mut last_error = String::new();

  for (encoding, format) in candidates {
    let hw = HwParams::any(&pcm).map_err(|error| error.to_string())?;
    let applied = (|| -> Result<(Frames, Frames), String> {
      hw.set_access(Access::RWInterleaved).map_err(|e| e.to_string())?;
      hw.set_format(format).map_err(|e| e.to_string())?;
      hw.set_channels(u32::from(channels)).map_err(|e| e.to_string())?;
      // 采样率必须精确匹配源文件：独占模式不做任何重采样
      hw.set_rate(sample_rate, ValueOr::Exact).map_err(|e| e.to_string())?;
      let period = hw
        .set_period_size_near(PERIOD_TARGET_FRAMES, ValueOr::Nearest)
        .map_err(|e| e.to_string())?;
      let buffer = hw
        .set_buffer_size_near(period * BUFFER_PERIOD_FACTOR)
        .map_err(|e| e.to_string())?;
      pcm.hw_params(&hw).map_err(|e| e.to_string())?;
      Ok((period, buffer))
    })();
    match applied {
      Ok((period, buffer)) => {
        negotiated = Some(((encoding, format), period, buffer));
        break;
      }
      Err(error) => last_error = error,
    }
  }

  let ((encoding, _format), period_frames, buffer_frames) = negotiated.ok_or_else(|| {
    format!(
      "No supported exclusive format for {} @ {sample_rate}Hz/{channels}ch: {last_error}",
      spec.hw_name
    )
  })?;

  // 起播阈值 = 整个缓冲：预填满后才启动，避免起播瞬间欠载
  let sw = pcm.sw_params_current().map_err(|error| error.to_string())?;
  sw.set_start_threshold(buffer_frames).map_err(|error| error.to_string())?;
  pcm.sw_params(&sw).map_err(|error| error.to_string())?;

  let bits = match encoding {
    ExclusiveEncoding::Int16 => 2usize,
    ExclusiveEncoding::Int32 | ExclusiveEncoding::Int32Valid24 => 4usize,
    ExclusiveEncoding::Float32 => 4usize,
    ExclusiveEncoding::Int24 => 3usize,
  };

  Ok((
    pcm,
    NegotiatedPlan {
      encoding,
      period_frames: period_frames as usize,
      buffer_frames,
      bytes_per_frame: bits * channels as usize,
    },
  ))
}

// ---------------------------------------------------------------------------
// 主播放循环
// ---------------------------------------------------------------------------

fn run_alsa_playback(
  request: ExclusivePlayRequest,
  control_rx: Receiver<ExclusiveControl>,
  init_tx: std::sync::mpsc::SyncSender<Result<String, String>>,
) -> Result<(), String> {
  let mut current_volume_balance_gain = request.volume_balance_gain;
  let (mut feed, sample_rate, channels, preferred_depth) = ExclusiveAudioFeed::open(
    &request.path,
    request.start_time,
    request.progress.clone(),
    current_volume_balance_gain,
    request.equalizer_handle.clone(),
    request.sound_effect_handle.clone(),
    request.user_volume.clone(),
    request.bit_perfect,
  )?;

  let spec = resolve_hw_device(request.device_name.as_deref())?;
  let (pcm, plan) = open_hw_pcm(&spec, sample_rate, channels, preferred_depth)?;
  let active_device_name = spec.label.clone();

  pcm.prepare().map_err(|error| error.to_string())?;
  let io: IO<u8> = pcm.io_bytes();

  let mut write_buffer =
    Vec::with_capacity(plan.period_frames.saturating_mul(plan.bytes_per_frame) + 64);

  // 起播统一在主循环处理：缓冲带 start_threshold（= 整缓冲），预填满即自动起播，
  // 因此暂停态绝不预填（否则 start_threshold 会绕过 is_playing 直接出声）。
  let mut is_playing = request.is_playing;
  let mut primed = false;

  let _ = init_tx.send(Ok(active_device_name));

  loop {
    while let Ok(command) = control_rx.try_recv() {
      match command {
        ExclusiveControl::Seek {
          time,
          is_playing: next_playing,
        } => {
          // seek 通过整体重建音源实现，重建失败则维持现状继续播。
          match reopen_alsa_feed(
            &request,
            current_volume_balance_gain,
            &mut feed,
            &pcm,
            time.as_secs_f64(),
          ) {
            Ok(()) => {
              is_playing = next_playing;
              primed = false;
            }
            Err(error) => {
              eprintln!("[alsa_exclusive] seek 打开新音源失败，保留当前播放: {error}");
            }
          }
        }
        ExclusiveControl::Stop => {
          let _ = pcm.drop();
          return Ok(());
        }
        // LoadTrack 仅 macOS CoreAudio 实现：Linux 独占会话走 teardown 重建。
        ExclusiveControl::LoadTrack { .. } => {}
        ExclusiveControl::SetVolumeBalance {
          enabled,
          target_gain,
        } => {
          current_volume_balance_gain = if enabled { target_gain } else { 1.0 };
          feed.normalizer_handle.set_target_gain(current_volume_balance_gain);
        }
        ExclusiveControl::SetEqualizerSettings { settings } => {
          request.equalizer_handle.set_settings(settings);
        }
        ExclusiveControl::SetSoundEffectSettings { settings } => {
          request.sound_effect_handle.set_settings(settings);
        }
      }
    }

    if !is_playing {
      if primed {
        // 暂停即清流：丢弃缓冲内残留并回到 PREPARED，恢复时重新预填
        let _ = pcm.drop();
        let _ = pcm.prepare();
        primed = false;
      }
      thread::sleep(Duration::from_millis(20));
      continue;
    }

    if !primed {
      prime_feeder(&pcm, &io, &mut feed, &plan, &mut write_buffer)?;
      pcm.start().map_err(|error| error.to_string())?;
      primed = true;
    }

    let available_frames = match pcm.avail_update() {
      Ok(frames) => frames as usize,
      Err(_) => {
        let _ = pcm.prepare();
        thread::sleep(Duration::from_millis(5));
        continue;
      }
    };
    if available_frames < plan.period_frames {
      thread::sleep(Duration::from_millis(5));
      continue;
    }
    let frames = available_frames.min(plan.period_frames);

    let ended = feed.read_frames_into(frames, plan.encoding, &mut write_buffer);
    if io.writei(&write_buffer).is_err() {
      // 欠载/XRun 等可恢复错误：重备流后继续
      let _ = pcm.prepare();
      thread::sleep(Duration::from_millis(5));
      continue;
    }

    // AB 循环：位置越过 B 点整体重建音源回跳 A 点（与 seek 同路径）。
    let mut ab_wrapped = false;
    if let Some(a_target) = super::exclusive_common::ab_loop_target(&request.progress) {
      if reopen_alsa_feed(
        &request,
        current_volume_balance_gain,
        &mut feed,
        &pcm,
        a_target,
      )
      .is_ok()
      {
        request.progress.ab_loop.wraps.fetch_add(1, Ordering::Relaxed);
        // 流已清空重备：主循环下一轮重新预填并起播
        primed = false;
        ab_wrapped = true;
      }
    }

    // 音源耗尽时收尾；但本轮刚发生 AB 回跳则继续播放（B 点可设在曲尾）。
    if ended && !ab_wrapped {
      let _ = pcm.drop();
      return Ok(());
    }
  }
}

/// 预填整个设备缓冲；越过 start_threshold 后设备自动进入 RUNNING 态。
/// 注意：这里绝不能再调 prepare()——对 RUNNING 流调用会清缓冲回到 PREPARED。
fn prime_feeder(
  pcm: &PCM,
  io: &IO<u8>,
  feed: &mut ExclusiveAudioFeed,
  plan: &NegotiatedPlan,
  write_buffer: &mut Vec<u8>,
) -> Result<(), String> {
  let total_frames = plan.buffer_frames as usize;
  let mut remaining = total_frames;
  while remaining > 0 {
    let frames = remaining.min(plan.period_frames);
    let _ = feed.read_frames_into(frames, plan.encoding, write_buffer);
    if io.writei(write_buffer).is_err() {
      break;
    }
    remaining -= frames;
  }
  Ok(())
}

/// 在指定时间点重建独占音源并回到 PREPARED 态；预填与起播由主循环统一处理。
fn reopen_alsa_feed(
  request: &ExclusivePlayRequest,
  balance_gain: f32,
  feed: &mut ExclusiveAudioFeed,
  pcm: &PCM,
  time_secs: f64,
) -> Result<(), String> {
  let _ = pcm.drop();
  let (next_feed, _, _, _) = ExclusiveAudioFeed::open(
    &request.path,
    Duration::from_secs_f64(time_secs.max(0.0)),
    request.progress.clone(),
    balance_gain,
    request.equalizer_handle.clone(),
    request.sound_effect_handle.clone(),
    request.user_volume.clone(),
    request.bit_perfect,
  )?;
  *feed = next_feed;
  pcm.prepare().map_err(|error| error.to_string())?;
  Ok(())
}
