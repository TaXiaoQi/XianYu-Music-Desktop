use crate::player::output_runtime::{
    boot_media_key_hub, broadcast_output_state, rebuild_output_stack, reopen_shared_pipeline,
    should_restore_for_default_device_change,
};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use crate::player::output_runtime::{
    drain_finished_exclusive, launch_exclusive_session, teardown_exclusive_session,
};
use crate::player::source_pipeline::{handle_play, reposition_playhead};
use crate::player::device::default_output_device_name;
use crate::player::loudness::VolumeNormalizerHandle;
use crate::player::output::shared::{restore_current_playback, SharedOutputBackend};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use crate::player::output::ExclusivePlayback;
use crate::player::output::{OutputBackend};
use crate::player::types::{ // 实现
    AbLoopedPayload, AudioCommand, AudioOutputMode, AudioOutputStatus, AudioSource,
    BufferedMonitor, PlaybackBufferPayload, PlaybackProgressPayload, PlayerState,
    SeekCompletedPayload, SharedProgress, SharedVisualizer,
};
use crate::remote::cache::{RemoteStreamSource};
use rodio::Sink;
use souvlaki::{MediaPlayback, MediaPosition};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Mutex, Arc};
use core::time::Duration;
use tauri::{AppHandle, Emitter};
use super::common::{
    confine_device_fault, confine_device_fault_with, elapsed_playback_time,
    wipe_progress_bookkeeping,
};
use super::watchdog::survey_stream_health;

// 播放线程空转时等待命令的节拍
const COMMAND_WAIT_TICK: Duration = Duration::from_millis(150);
// 进度事件两次广播之间的最小间隔
const PROGRESS_BROADCAST_SPACING: Duration = Duration::from_millis(500);
// 输出后端丢失后，多久再尝试一次自救
const OUTPUT_RECOVERY_SPACING: Duration = Duration::from_millis(1000);

pub fn init_player(app: &AppHandle) -> PlayerState { // init_player
    let (command_tx, command_rx) = channel::<AudioCommand>();
    // macOS：系统默认输出设备热切换监听（去抖 500ms 投递 DefaultDeviceChanged）
    #[cfg(target_os = "macos")]
    crate::player::default_device_listener::spawn_default_device_listener(command_tx.clone());
    let runtime_progress = Arc::new(SharedProgress {
        is_playing: Arc::new(AtomicBool::new(false)),
        total_duration_secs: Arc::new(AtomicU64::default()),
        buffered: Arc::new(BufferedMonitor::new()),
        start_failed_reason: Arc::new(std::sync::Mutex::new(None)),
        start_failed: Arc::new(AtomicBool::new(false)),
        visualizer: Arc::new(SharedVisualizer::new()),
        channels: Arc::new(AtomicU32::from(2)),
        sample_rate: Arc::new(AtomicU32::from(44_100)),
        samples_played: Arc::new(AtomicU64::default()),
        skipped_samples: Arc::new(AtomicU64::default()),
        ab_loop: Arc::new(crate::player::ab_loop::AbLoopState::new()),
    });
    let live_progress = runtime_progress.clone();
    let worker_app = app.clone();
    let media_hub = boot_media_key_hub(app);
    let output_status_slot = Arc::new(Mutex::new(AudioOutputStatus::default()));
    let worker_status = output_status_slot.clone();
    let worker_controls = media_hub.clone();

    let worker_eq = Arc::new(crate::player::equalizer::EqualizerHandle::new(
        crate::player::equalizer::EqualizerSettings::default(), // 实现
    ));
    let worker_se = Arc::new(crate::player::sound_effect::SoundEffectHandle::new(
        crate::player::sound_effect::SoundEffectSettings::default(), // 默认音效参数
    )); // 构造完成
    let master_volume = Arc::new(AtomicU32::new(1.0_f32.to_bits()));
    let worker_master_volume = master_volume.clone();

    std::thread::spawn(move || {
        let audio_host = cpal::default_host();
        let mut chosen_device: Option<String> = None;
        let mut shared_out = SharedOutputBackend::open(&audio_host, None).ok();
        let mut sink_slot: Option<Sink> = None;
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        let mut exclusive_session: Option<ExclusivePlayback> = None;
        let mut active_file_path = String::new();
        let mut speaker_gain = 1.0_f32;
        let tempo_scale = 1.0_f32;
        let mut audible = false;
        let mut wanted_mode = AudioOutputMode::Shared;
        let mut live_mode = AudioOutputMode::Shared;
        let mut downgrade_note: Option<String> = None;
        let mut prior_system_default = default_output_device_name(&audio_host);
        let mut live_device_label = shared_out
            .as_ref()
            .map(|backend| backend.active_device_name().to_string());
        let mut loudness_slot: Option<VolumeNormalizerHandle> = None;
        let mut balance_gain_live = 1.0_f32;
        let mut dsd_passthrough_live = true;
        let mut bit_perfect_live = false;
        let mut last_progress_burst = std::time::Instant::now();
        let mut last_ab_wraps_broadcast: u64 = 0;
        let mut last_output_salvage = std::time::Instant::now();
        let mut remote_feed: Option<RemoteStreamSource> = None;
        let mut temp_file_feed: Option<crate::player::stream_cache::StreamingTempFileState> = None;
        let mut watchdog_held_sink = false;
        let mut watchdog_buffer_flag = false;
        let mut watchdog_starve_marker: Option<std::time::Instant> = None;
        let mut watchdog_grace_marker: Option<std::time::Instant> = None;
        let mut stream_over_network = false;
        // CoreAudio 监听器投递的默认设备变更标记（命令分支置位，节拍统一重建）
        #[cfg(target_os = "macos")]
        let mut default_device_event_pending = false;
        // 无缝播放/交叉淡入淡出/跳过静音：运行期特性参数 + 活动链的无缝装备
        let mut features = crate::player::types::PlaybackFeatures::default();
        let mut gapless_rig: Option<crate::player::source_pipeline::GaplessRig> = None;
        let mut transition_watch_seq: u64 = 0;
        // 预拼接下一首的音量平衡增益，拼接完成时应用到响度归一化句柄
        let mut pending_splice_gain: Option<f32> = None;

        if let Some(backend) = &shared_out {
            sink_slot = backend.create_sink().ok();
        }

        broadcast_output_state(
            &worker_app,
            &worker_status,
            &chosen_device,
            &live_device_label,
            wanted_mode,
            live_mode,
            &downgrade_note,
        );

        'command_pump: loop {
            live_progress.is_playing.store(audible, Ordering::Relaxed);
            survey_stream_health(
                &live_progress,
                &sink_slot,
                stream_over_network,
                audible,
                &worker_app,
                &mut watchdog_held_sink,
                &mut watchdog_buffer_flag,
                &mut watchdog_starve_marker,
                &mut watchdog_grace_marker,
            );

            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            let drained = confine_device_fault_with(|| {
                drain_finished_exclusive(
                    &mut exclusive_session,
                    &chosen_device,
                    &mut shared_out,
                    &audio_host,
                    &mut sink_slot,
                    &mut live_device_label,
                    &mut wanted_mode,
                    &mut live_mode,
                    &mut downgrade_note,
                    &active_file_path,
                    audible,
                    &live_progress,
                    worker_eq.clone(),
                    worker_se.clone(),
                    worker_master_volume.clone(),
                    balance_gain_live,
                    &mut loudness_slot,
                    remote_feed.as_ref(),
                    temp_file_feed.as_ref(),
                    &worker_app,
                    &worker_status,
                    &mut prior_system_default,
                    features,
                )
            })
            .unwrap_or((false, None));
            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
            // 独占会话异常断开回落共享：新链就位，换上它的无缝装备
            if drained.1.is_some() {
                gapless_rig = drained.1;
                transition_watch_seq = 0;
                pending_splice_gain = None;
            }

            #[cfg(target_os = "macos")]
            // 独占无缝管线：seek 重建链后 feeder 线程把新装备放进槽位，这里换上
            // （watch_seq 直接同步到新 transition，避免误报切换事件）
            if let Some((rig, loudness)) =
                exclusive_session.as_mut().and_then(|s| s.take_gapless_rig())
            {
                transition_watch_seq = rig.transition.seq.load(Ordering::Relaxed);
                gapless_rig = Some(rig);
                loudness_slot = Some(loudness);
                pending_splice_gain = None;
            }

            // 无缝拼接/交叉淡入淡出过渡检测：seq 变化说明采样来源已切到下一首。
            // 此时进度基线归零、时长换新、响度增益切新曲，并广播事件让前端推进队列。
            if let Some(rig) = &gapless_rig {
                let seq = rig.transition.seq.load(Ordering::Relaxed);
                if seq != transition_watch_seq {
                    transition_watch_seq = seq;
                    live_progress.samples_played.store(0, Ordering::Relaxed);
                    live_progress.skipped_samples.store(0, Ordering::Relaxed);
                    let new_ms = rig.transition.duration_ms.load(Ordering::Relaxed);
                    if new_ms > 0 {
                        live_progress
                            .total_duration_secs
                            .store((new_ms as f64 / 1000.0).to_bits(), Ordering::Relaxed);
                    }
                    if let (Some(leveler), Some(gain)) =
                        (loudness_slot.as_ref(), pending_splice_gain.take())
                    {
                        // 交叉窗内新旧两曲共用外层归一化链，取新曲增益（与移动端一致）
                        leveler.set_target_gain(gain);
                    }
                    let duration_secs = f64::from_bits(
                        live_progress.total_duration_secs.load(Ordering::Relaxed),
                    );
                    let _ = worker_app.emit(
                        "playback:transitioned",
                        crate::player::types::PlaybackTransitionedPayload { seq, duration_secs },
                    );
                }
            }

            match command_rx.recv_timeout(COMMAND_WAIT_TICK) {
                Ok(incoming) => {
                    let outcome =
                        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match incoming {
                            AudioCommand::Play {
                                source: music_source,
                                output_mode: requested_mode,
                                start_offset_ms: begin_at_ms,
                                volume_balance_gain: requested_balance,
                                dsd_native_passthrough,
                                bit_perfect,
                            } => {
                                wanted_mode = requested_mode;
                                balance_gain_live = requested_balance;
                                dsd_passthrough_live = dsd_native_passthrough;
                                bit_perfect_live = bit_perfect;
                                let stream_backed = music_source.is_network_backed();
                                let track_label = music_source.display_path();
                                remote_feed = match &music_source {
                                    AudioSource::RemoteWebDav(web) => Some(web.clone()),
                                    AudioSource::LocalFile(_) => None,
                                    AudioSource::StreamingTempFile(_) => None,
                                };
                                temp_file_feed = match &music_source {
                                    AudioSource::StreamingTempFile(cache) => Some(cache.clone()),
                                    _ => None,
                                };
                                stream_over_network = stream_backed;
                                watchdog_held_sink = false;
                                watchdog_buffer_flag = false;
                                watchdog_starve_marker = None;
                                watchdog_grace_marker = None;
                                // 换曲即作废旧无缝装备（新链就位后由前端重新预拼接）
                                gapless_rig = None;
                                pending_splice_gain = None;
                                // 换曲即作废 AB 循环（区间属于上一首）
                                live_progress.ab_loop.clear();

                                if let Some(sink) = &sink_slot {
                                    sink.stop();
                                }
                                sink_slot = None;
                                // macOS LoadTrack：活跃独占会话且新曲与协商格式一致时原地换曲，
                                // 免 teardown 重协商（设备不停）；不一致回退下方重建路径。
                                #[cfg(target_os = "macos")]
                                let loaded_in_place =
                                    if requested_mode == AudioOutputMode::WasapiExclusive
                                        && !stream_backed
                                        && live_mode == AudioOutputMode::WasapiExclusive
                                    {
                                        let exclusive_start = begin_at_ms
                                            .map(Duration::from_millis)
                                            .unwrap_or(Duration::ZERO);
                                        exclusive_session.as_ref().is_some_and(|session| {
                                            session.try_load_track(&track_label, exclusive_start, true)
                                        })
                                    } else {
                                        false
                                    };
                                #[cfg(not(target_os = "macos"))]
                                let loaded_in_place = false;

                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if !loaded_in_place {
                                    teardown_exclusive_session(&mut exclusive_session);
                                }

                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if loaded_in_place {
                                    // 原地换曲就位：进度由新音源重写，rig 由轮询头部接管
                                    active_file_path = track_label;
                                    audible = true;
                                    shared_out = None;
                                    broadcast_output_state(
                                        &worker_app,
                                        &worker_status,
                                        &chosen_device,
                                        &live_device_label,
                                        wanted_mode,
                                        live_mode,
                                        &downgrade_note,
                                    );
                                    return;
                                }

                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if requested_mode == AudioOutputMode::WasapiExclusive
                                    && !stream_backed
                                {
                                    let exclusive_start = begin_at_ms
                                        .map(Duration::from_millis)
                                        .unwrap_or(Duration::ZERO);
                                    match launch_exclusive_session(
                                        track_label.clone(),
                                        chosen_device.clone(),
                                        speaker_gain,
                                        true,
                                        exclusive_start,
                                        &live_progress,
                                        balance_gain_live,
                                        worker_eq.clone(),
                                        worker_se.clone(),
                                        worker_master_volume.clone(),
                                        dsd_passthrough_live,
                                        bit_perfect_live,
                                        features,
                                    ) {
                                        Ok(session) => {
                                            if chosen_device.is_none() {
                                                prior_system_default =
                                                    default_output_device_name(&audio_host);
                                            }
                                            live_device_label =
                                                Some(session.active_device_name().to_string());
                                            live_mode = AudioOutputMode::WasapiExclusive;
                                            downgrade_note = None;
                                            active_file_path = track_label;
                                            audible = true;
                                            exclusive_session = Some(session);
                                            sink_slot = None;
                                            shared_out = None;

                                            // 独占无缝管线：取走会话产出的无缝装备
                                            // （预拼接槽位/transition 监听与共享模式同一套）
                                            #[cfg(target_os = "macos")]
                                            if let Some((rig, loudness)) = exclusive_session
                                                .as_mut()
                                                .unwrap()
                                                .take_gapless_rig()
                                            {
                                                gapless_rig = Some(rig);
                                                loudness_slot = Some(loudness);
                                                transition_watch_seq =
                                                    gapless_rig.as_ref().unwrap().transition.seq.load(Ordering::Relaxed);
                                            }

                                            broadcast_output_state(
                                                &worker_app,
                                                &worker_status,
                                                &chosen_device,
                                                &live_device_label,
                                                wanted_mode,
                                                live_mode,
                                                &downgrade_note,
                                            );
                                            return;
                                        }
                                        Err(error) => {
                                            live_mode = AudioOutputMode::Shared;
                                            downgrade_note = Some(error);
                                        }
                                    }
                                }
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if requested_mode == AudioOutputMode::WasapiExclusive
                                    && stream_backed
                                {
                                    live_mode = AudioOutputMode::Shared;
                                    downgrade_note =
                                        Some("网络音频使用共享模式缓冲播放".to_string());
                                }

                                #[cfg(not(any(windows, target_os = "macos")))]
                                if requested_mode == AudioOutputMode::WasapiExclusive {
                                    live_mode = AudioOutputMode::Shared;
                                    downgrade_note = Some(
                                        "Exclusive output mode is only available on Windows and macOS"
                                            .to_string(),
                                    );
                                }

                                if live_mode == AudioOutputMode::Shared {
                                    confine_device_fault(|| {
                                        shared_out = SharedOutputBackend::open(
                                            &audio_host,
                                            chosen_device.as_deref(),
                                        )
                                        .ok();
                                    });
                                    if chosen_device.is_none() {
                                        prior_system_default =
                                            default_output_device_name(&audio_host);
                                    }
                                    live_device_label = shared_out
                                        .as_ref()
                                        .map(|backend| backend.active_device_name().to_string());
                                }

                                broadcast_output_state(
                                    &worker_app,
                                    &worker_status,
                                    &chosen_device,
                                    &live_device_label,
                                    wanted_mode,
                                    live_mode,
                                    &downgrade_note,
                                );

                                gapless_rig = handle_play(
                                    music_source,
                                    &shared_out,
                                    &mut sink_slot,
                                    &mut active_file_path,
                                    &mut audible,
                                    &live_progress,
                                    begin_at_ms,
                                    balance_gain_live,
                                    &mut loudness_slot,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    features,
                                );
                                transition_watch_seq = 0;
                                if tempo_scale != 1.0 {
                                    if let Some(sink) = &sink_slot {
                                        sink.set_speed(tempo_scale);
                                    }
                                }
                            }
                            AudioCommand::Pause => {
                                audible = false;
                                gapless_rig = None;
                                pending_splice_gain = None;
                                if watchdog_buffer_flag {
                                    watchdog_buffer_flag = false;
                                    let _ = worker_app.emit(
                                        "playback:buffer",
                                        PlaybackBufferPayload { buffering: false },
                                    );
                                }
                                if let Some(sink) = &sink_slot {
                                    sink.stop();
                                }
                                sink_slot = None;
                                loudness_slot = None;
                                shared_out = None;
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                teardown_exclusive_session(&mut exclusive_session);
                            }
                            AudioCommand::Stop => {
                                audible = false;
                                active_file_path.clear();
                                wipe_progress_bookkeeping(&live_progress);
                                gapless_rig = None;
                                pending_splice_gain = None;
                                live_progress.ab_loop.clear();
                                watchdog_held_sink = false;
                                watchdog_buffer_flag = false;
                                watchdog_starve_marker = None;
                                watchdog_grace_marker = None;
                                let _ = worker_app.emit(
                                    "playback:buffer",
                                    PlaybackBufferPayload { buffering: false },
                                );
                                if let Some(sink) = &sink_slot {
                                    sink.stop();
                                }
                                sink_slot = None;
                                loudness_slot = None;
                                shared_out = None;
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                teardown_exclusive_session(&mut exclusive_session);
                            }
                            AudioCommand::Resume => {
                                audible = true;
                                if active_file_path.is_empty() {
                                    return;
                                }
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                let stream_backed = stream_over_network;
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if wanted_mode == AudioOutputMode::WasapiExclusive && !stream_backed
                                {
                                    teardown_exclusive_session(&mut exclusive_session);
                                    match launch_exclusive_session(
                                        active_file_path.clone(),
                                        chosen_device.clone(),
                                        speaker_gain,
                                        true,
                                        elapsed_playback_time(&live_progress),
                                        &live_progress,
                                        balance_gain_live,
                                        worker_eq.clone(),
                                        worker_se.clone(),
                                        worker_master_volume.clone(),
                                        dsd_passthrough_live,
                                        bit_perfect_live,
                                        features,
                                    ) {
                                        Ok(session) => {
                                            if chosen_device.is_none() {
                                                prior_system_default =
                                                    default_output_device_name(&audio_host);
                                            }
                                            live_device_label =
                                                Some(session.active_device_name().to_string());
                                            live_mode = AudioOutputMode::WasapiExclusive;
                                            downgrade_note = None;
                                            exclusive_session = Some(session);
                                            sink_slot = None;
                                            shared_out = None;
                                            loudness_slot = None;
                                            // 暂停恢复重建独占会话：换上新的无缝装备
                                            #[cfg(target_os = "macos")]
                                            if let Some((rig, loudness)) = exclusive_session
                                                .as_mut()
                                                .unwrap()
                                                .take_gapless_rig()
                                            {
                                                gapless_rig = Some(rig);
                                                loudness_slot = Some(loudness);
                                                transition_watch_seq =
                                                    gapless_rig.as_ref().unwrap().transition.seq.load(Ordering::Relaxed);
                                            }
                                            broadcast_output_state(
                                                &worker_app,
                                                &worker_status,
                                                &chosen_device,
                                                &live_device_label,
                                                wanted_mode,
                                                live_mode,
                                                &downgrade_note,
                                            );
                                            return;
                                        }
                                        Err(error) => {
                                            downgrade_note = Some(error);
                                        }
                                    }
                                }

                                confine_device_fault(|| {
                                    shared_out = SharedOutputBackend::open(
                                        &audio_host,
                                        chosen_device.as_deref(),
                                    )
                                    .ok();
                                });
                                if chosen_device.is_none() {
                                    prior_system_default = default_output_device_name(&audio_host);
                                }
                                live_device_label = shared_out
                                    .as_ref()
                                    .map(|backend| backend.active_device_name().to_string());
                                live_mode = AudioOutputMode::Shared;
                                gapless_rig = restore_current_playback(
                                    &shared_out,
                                    &mut sink_slot,
                                    &active_file_path,
                                    true,
                                    &live_progress,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    balance_gain_live,
                                    &mut loudness_slot,
                                    remote_feed.as_ref(),
                                    temp_file_feed.as_ref(),
                                    features,
                                );
                                transition_watch_seq = 0;
                                if tempo_scale != 1.0 {
                                    if let Some(sink) = &sink_slot {
                                        sink.set_speed(tempo_scale);
                                    }
                                }
                                broadcast_output_state(
                                    &worker_app,
                                    &worker_status,
                                    &chosen_device,
                                    &live_device_label,
                                    wanted_mode,
                                    live_mode,
                                    &downgrade_note,
                                );
                            }
                            AudioCommand::Seek {
                                time: requested_time,
                                is_playing: should_resume,
                                request_id: pending_id,
                            } => {
                                // seek 落点在 [A,B] 区间外：AB 循环随本次跳转作废（双保险，前端同样处理）。
                                if let Some((a_secs, b_secs)) = live_progress.ab_loop.secs() {
                                    if requested_time < a_secs - 0.05
                                        || requested_time > b_secs + 0.05
                                    {
                                        live_progress.ab_loop.clear();
                                    }
                                }
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if let Some(session) = &exclusive_session {
                                    let landing = requested_time.max(0.0);
                                    audible = should_resume;
                                    session.seek(Duration::from_secs_f64(landing), should_resume);
                                    let _ = worker_app.emit(
                                        "seek_completed",
                                        SeekCompletedPayload {
                                            request_id: pending_id,
                                            time: landing,
                                        },
                                    );
                                    return;
                                }

                                watchdog_held_sink = false;
                                watchdog_buffer_flag = false;
                                watchdog_starve_marker = None;
                                watchdog_grace_marker = None;

                                let rebuilt_rig = reposition_playhead(
                                    requested_time,
                                    should_resume,
                                    pending_id,
                                    &shared_out,
                                    &mut sink_slot,
                                    &active_file_path,
                                    &mut audible,
                                    &live_progress,
                                    &worker_app,
                                    balance_gain_live,
                                    &mut loudness_slot,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    remote_feed.as_ref(),
                                    temp_file_feed.as_ref(),
                                    features,
                                );
                                // 原地 seek 返回 None（装备沿用，跳过静音计数已在链内复位）；
                                // 重建链返回新装备
                                if rebuilt_rig.is_some() {
                                    gapless_rig = rebuilt_rig;
                                    transition_watch_seq = 0;
                                    pending_splice_gain = None;
                                }
                            }
                            AudioCommand::SetVolume(target_bits) => {
                                speaker_gain = target_bits;
                                worker_master_volume
                                    .store(target_bits.to_bits(), Ordering::Relaxed);
                            }
                            AudioCommand::SetDevice(picked_device) => {
                                chosen_device = picked_device;

                                if let Some(sink) = &sink_slot {
                                    sink.stop();
                                }
                                sink_slot = None;
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                teardown_exclusive_session(&mut exclusive_session);

                                let rebuilt_rig = confine_device_fault_with(|| {
                                    rebuild_output_stack(
                                        &chosen_device,
                                        &mut shared_out,
                                        &audio_host,
                                        &mut sink_slot,
                                        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                        &mut exclusive_session,
                                        &mut live_device_label,
                                        &mut live_mode,
                                        &mut downgrade_note,
                                        wanted_mode,
                                        &active_file_path,
                                        speaker_gain,
                                        audible,
                                        &live_progress,
                                        balance_gain_live,
                                        worker_eq.clone(),
                                        worker_se.clone(),
                                        worker_master_volume.clone(),
                                        &mut loudness_slot,
                                        remote_feed.as_ref(),
                                        temp_file_feed.as_ref(),
                                        dsd_passthrough_live,
                                        bit_perfect_live,
                                        features,
                                    )
                                })
                                .unwrap_or(None);
                                if rebuilt_rig.is_some() {
                                    gapless_rig = rebuilt_rig;
                                    transition_watch_seq = 0;
                                    pending_splice_gain = None;
                                }
                                if tempo_scale != 1.0 {
                                    if let Some(sink) = &sink_slot {
                                        sink.set_speed(tempo_scale);
                                    }
                                }
                                if chosen_device.is_none() {
                                    prior_system_default = default_output_device_name(&audio_host);
                                }

                                broadcast_output_state(
                                    &worker_app,
                                    &worker_status,
                                    &chosen_device,
                                    &live_device_label,
                                    wanted_mode,
                                    live_mode,
                                    &downgrade_note,
                                );
                            }
                            AudioCommand::SetOutputMode(switch_to) => {
                                wanted_mode = switch_to;

                                if let Some(sink) = &sink_slot {
                                    sink.stop();
                                }
                                sink_slot = None;
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                teardown_exclusive_session(&mut exclusive_session);

                                let rebuilt_rig = confine_device_fault_with(|| {
                                    rebuild_output_stack(
                                        &chosen_device,
                                        &mut shared_out,
                                        &audio_host,
                                        &mut sink_slot,
                                        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                        &mut exclusive_session,
                                        &mut live_device_label,
                                        &mut live_mode,
                                        &mut downgrade_note,
                                        wanted_mode,
                                        &active_file_path,
                                        speaker_gain,
                                        audible,
                                        &live_progress,
                                        balance_gain_live,
                                        worker_eq.clone(),
                                        worker_se.clone(),
                                        worker_master_volume.clone(),
                                        &mut loudness_slot,
                                        remote_feed.as_ref(),
                                        temp_file_feed.as_ref(),
                                        dsd_passthrough_live,
                                        bit_perfect_live,
                                        features,
                                    )
                                })
                                .unwrap_or(None);
                                if rebuilt_rig.is_some() {
                                    gapless_rig = rebuilt_rig;
                                    transition_watch_seq = 0;
                                    pending_splice_gain = None;
                                }
                                if tempo_scale != 1.0 {
                                    if let Some(sink) = &sink_slot {
                                        sink.set_speed(tempo_scale);
                                    }
                                }
                                if chosen_device.is_none() {
                                    prior_system_default = default_output_device_name(&audio_host);
                                }

                                broadcast_output_state(
                                    &worker_app,
                                    &worker_status,
                                    &chosen_device,
                                    &live_device_label,
                                    wanted_mode,
                                    live_mode,
                                    &downgrade_note,
                                );
                            }
                            AudioCommand::SetVolumeBalance {
                                enabled: balance_on,
                                target_gain: requested_gain,
                            } => {
                                let effective_gain = if balance_on { requested_gain } else { 1.0 };
                                balance_gain_live = effective_gain;

                                if let Some(ref leveler) = loudness_slot {
                                    leveler.set_target_gain(effective_gain);
                                }

                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if let Some(ref session) = exclusive_session {
                                    session.set_volume_balance(balance_on, requested_gain);
                                }
                            }
                            AudioCommand::SetEqualizerSettings { settings: curve } => {
                                worker_eq.set_settings(curve.clone());
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if let Some(ref session) = exclusive_session {
                                    session.set_equalizer_settings(curve);
                                }
                            }
                            AudioCommand::SetSoundEffectSettings { settings: flavor } => {
                                worker_se.set_settings(flavor.clone());
                                #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                                if let Some(ref session) = exclusive_session {
                                    session.set_sound_effect_settings(flavor);
                                }
                            }
                            AudioCommand::SetPlaybackFeatures(next_features) => {
                                features = next_features;
                                // 运行期直接作用于活动链，不重启管线
                                if let Some(rig) = &gapless_rig {
                                    rig.crossfade_ms
                                        .store(features.crossfade_ms, Ordering::Relaxed);
                                    rig.skip_state.apply(
                                        features.skip_silence_enabled,
                                        features.skip_threshold_db,
                                        features.skip_keep_ms,
                                    );
                                }
                            }
                            AudioCommand::PrepareNext(payload) => {
                                // 任何拒绝路径都必须回执：前端靠 prepare-rejected 撤回
                                // 自动切歌抑制，静默丢弃会让前端永久卡在当前曲。
                                let reject = |app: &AppHandle, path: &str| {
                                    let _ = app.emit(
                                        "playback:prepare-rejected",
                                        path.to_string(),
                                    );
                                };
                                let Some(rig) = &gapless_rig else {
                                    reject(&worker_app, &payload.for_path);
                                    return;
                                };
                                // 会话校验：预拼接针对的曲目必须仍是当前曲目，过期即弃
                                if payload.for_path != active_file_path {
                                    reject(&worker_app, &payload.for_path);
                                    return;
                                }
                                let prepared =
                                    crate::player::queue_producer::PreparedSource {
                                        producer: Box::new(
                                            crate::player::silence_skip::SilenceSkipProducer::new(
                                                payload.producer,
                                                payload.channels,
                                                payload.sample_rate,
                                                rig.skip_state.clone(),
                                            ),
                                        ),
                                        sample_rate: payload.sample_rate,
                                        channels: payload.channels,
                                        duration: payload.duration,
                                    };
                                // 格式与当前流不一致无法拼接：回执拒绝，前端撤回自动切歌抑制
                                let cur_rate =
                                    live_progress.sample_rate.load(Ordering::Relaxed);
                                let cur_channels =
                                    live_progress.channels.load(Ordering::Relaxed) as u16;
                                if !crate::player::queue_producer::can_splice(
                                    cur_rate,
                                    cur_channels,
                                    &prepared,
                                ) {
                                    let _ = worker_app.emit(
                                        "playback:prepare-rejected",
                                        payload.for_path.clone(),
                                    );
                                    return;
                                }
                                if let Ok(mut slot) = rig.slot.lock() {
                                    *slot = Some(prepared);
                                }
                                pending_splice_gain = Some(payload.balance_gain);
                            }
                            AudioCommand::CancelPrepareNext => {
                                if let Some(rig) = &gapless_rig {
                                    if let Ok(mut slot) = rig.slot.lock() {
                                        *slot = None;
                                    }
                                }
                                pending_splice_gain = None;
                            }
                            AudioCommand::SetAbLoop { a_secs, b_secs } => {
                                live_progress.ab_loop.set(a_secs, b_secs);
                            }
                            AudioCommand::ClearAbLoop => {
                                live_progress.ab_loop.clear();
                            }
                            // 仅 macOS 监听器投递（default_device_listener 为 macos 门控模块）
                            #[cfg(target_os = "macos")]
                            AudioCommand::DefaultDeviceChanged => {
                                // 监听器去抖后的系统默认设备变更：只置标记，
                                // 重建统一在下一轮节拍（Timeout 分支）完成
                                default_device_event_pending = true;
                            }
                            #[cfg(not(target_os = "macos"))]
                            AudioCommand::DefaultDeviceChanged => { /* 非 mac 无监听器投递 */ }
                        }));
                    if outcome.is_err() {
                        eprintln!(
                            "[Audio][rust] 播放命令处理 panic，已隔离（不终止播放线程，命令通道保持存活）"
                        );
                    }
                }
                Err(RecvTimeoutError::Timeout) => { // 实现
                    #[cfg(target_os = "macos")]
                    let listener_follow = default_device_event_pending;
                    #[cfg(target_os = "macos")]
                    {
                        default_device_event_pending = false;
                    }
                    #[cfg(not(target_os = "macos"))]
                    let listener_follow = false;
                    if chosen_device.is_none() {
                        let refreshed_default = default_output_device_name(&audio_host);

                        // 播放中却连共享后端都没有：周期性尝试自救
                        let needs_output_salvage = audible
                            && shared_out.is_none()
                            && live_mode == AudioOutputMode::Shared
                            && last_output_salvage.elapsed() >= OUTPUT_RECOVERY_SPACING;
                        if needs_output_salvage {
                            last_output_salvage = std::time::Instant::now();
                            if let Some(sink) = &sink_slot {
                                sink.stop(); // 实现
                            }
                            sink_slot = None;
                            let salvaged_rig = confine_device_fault_with(|| {
                                reopen_shared_pipeline(
                                    &chosen_device,
                                    &mut shared_out,
                                    &audio_host,
                                    &mut sink_slot,
                                    &mut live_device_label,
                                    &active_file_path,
                                    audible,
                                    &live_progress,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    balance_gain_live,
                                    &mut loudness_slot,
                                    remote_feed.as_ref(),
                                    temp_file_feed.as_ref(),
                                    features,
                                )
                            })
                            .unwrap_or(None);
                            if salvaged_rig.is_some() {
                                gapless_rig = salvaged_rig;
                                transition_watch_seq = 0;
                                pending_splice_gain = None;
                            }
                            if shared_out.is_some() {
                                downgrade_note = None;
                                live_progress.start_failed.store(false, Ordering::Relaxed);
                                if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
                                    *reason = None;
                                }
                                prior_system_default = refreshed_default.clone();
                            } else {
                                downgrade_note = Some(
                                    "未检测到可用的音频输出设备，请检查扬声器/耳机是否已连接"
                                        .to_string(),
                                );
                            }
                            broadcast_output_state(
                                &worker_app,
                                &worker_status,
                                &chosen_device,
                                &live_device_label,
                                wanted_mode,
                                live_mode,
                                &downgrade_note,
                            );
                        }

                        // 系统默认设备换了且我们在裸奔跟随（轮询检测或监听器事件，
                        // 暂停态也重建——恢复播放直接落新设备）：整体重建输出链
                        if (audible
                            && should_restore_for_default_device_change(
                                &chosen_device,
                                &prior_system_default,
                                &refreshed_default,
                                &live_device_label,
                            ))
                            || listener_follow
                        {
                            prior_system_default = refreshed_default;
                            if let Some(sink) = &sink_slot {
                                sink.stop(); // 实现
                            }
                            sink_slot = None;
                            shared_out = None;
                            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                            teardown_exclusive_session(&mut exclusive_session);

                            #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
                            let device_change_rig = confine_device_fault_with(|| {
                                rebuild_output_stack(
                                    &chosen_device,
                                    &mut shared_out,
                                    &audio_host,
                                    &mut sink_slot,
                                    &mut exclusive_session,
                                    &mut live_device_label,
                                    &mut live_mode,
                                    &mut downgrade_note,
                                    wanted_mode,
                                    &active_file_path,
                                    speaker_gain,
                                    audible,
                                    &live_progress,
                                    balance_gain_live,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    &mut loudness_slot,
                                    remote_feed.as_ref(),
                                    temp_file_feed.as_ref(),
                                    dsd_passthrough_live,
                                    bit_perfect_live,
                                    features,
                                )
                            })
                            .unwrap_or(None);
                            #[cfg(not(any(windows, target_os = "macos")))]
                            let device_change_rig = confine_device_fault_with(|| {
                                rebuild_output_stack(
                                    &chosen_device,
                                    &mut shared_out,
                                    &audio_host,
                                    &mut sink_slot,
                                    &mut live_device_label,
                                    &mut live_mode,
                                    &mut downgrade_note,
                                    wanted_mode,
                                    &active_file_path,
                                    speaker_gain,
                                    audible,
                                    &live_progress,
                                    balance_gain_live,
                                    worker_eq.clone(),
                                    worker_se.clone(),
                                    worker_master_volume.clone(),
                                    &mut loudness_slot,
                                    remote_feed.as_ref(),
                                    temp_file_feed.as_ref(),
                                    dsd_passthrough_live,
                                    bit_perfect_live,
                                    features,
                                )
                            })
                            .unwrap_or(None);
                            if device_change_rig.is_some() {
                                gapless_rig = device_change_rig;
                                transition_watch_seq = 0;
                                pending_splice_gain = None;
                            }

                            broadcast_output_state(
                                &worker_app,
                                &worker_status,
                                &None,
                                &live_device_label,
                                wanted_mode,
                                live_mode,
                                &downgrade_note,
                            );
                        }
                    }

                    if audible && last_progress_burst.elapsed() >= PROGRESS_BROADCAST_SPACING {
                        last_progress_burst = std::time::Instant::now();
                        let position = elapsed_playback_time(&live_progress).as_secs_f64();
                        let duration_bits =
                            live_progress.total_duration_secs.load(Ordering::Relaxed);
                        let duration = f64::from_bits(duration_bits);
                        let _ = worker_app.emit(
                            "playback:progress",
                            PlaybackProgressPayload {
                                position,
                                duration,
                                is_playing: true,
                            },
                        );

                        // AB 循环回跳通知（计数变化即发，前端刷新 A/B 标记态）
                        let ab_wraps = live_progress.ab_loop.wraps.load(Ordering::Relaxed);
                        if ab_wraps != last_ab_wraps_broadcast {
                            last_ab_wraps_broadcast = ab_wraps;
                            let _ = worker_app.emit(
                                "playback:ab-looped",
                                AbLoopedPayload { wraps: ab_wraps },
                            );
                        }

                        if let Ok(mut hub_guard) = worker_controls.lock() {
                            if let Some(mounted) = hub_guard.as_mut() {
                                let marker =
                                    MediaPosition(Duration::from_secs_f64(position.max(0.0)));
                                let _ = mounted.set_playback(MediaPlayback::Playing {
                                    progress: Some(marker),
                                });
                            }
                        }
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break 'command_pump,
            }
        }
    });

    PlayerState { // 实现
        tx: Mutex::new(command_tx),
        progress: runtime_progress,
        playback_id: Arc::new(AtomicU64::default()),
        controls: media_hub,
        output_status: output_status_slot,
        user_volume: master_volume,
    }
}
