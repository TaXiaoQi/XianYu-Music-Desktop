use super::remote_reader::RemoteRangeReader;

/// 无缝播放会话装备：链构建时创建，命令线程持有以驱动预拼接与运行期参数。
/// 换链（手动切歌/暂停/设备切换）即作废，由前端在新链就位后重新预拼接。
pub(crate) struct GaplessRig {
    pub slot: crate::player::queue_producer::NextSlot,
    pub transition: Arc<crate::player::queue_producer::TransitionState>,
    pub skip_state: Arc<crate::player::silence_skip::SkipSilenceState>,
    pub crossfade_ms: Arc<AtomicU64>,
}

/// 无缝管线链头：不含 TimedSource（独占喂送路径自行计数进度，链内再加
/// TimedSource 会双计）；共享模式由 feed_decoder_chain 外层补 TimedSource。
pub(crate) type GaplessChainHead = Box<dyn Source<Item = f32> + Send>;

/// 组装完成的无缝管线：链头 + 无缝装备 + 响度句柄 + 采样格式。
pub(crate) struct GaplessChain {
    pub head: GaplessChainHead,
    pub rig: GaplessRig,
    pub loudness: VolumeNormalizerHandle,
    /// 采样格式：仅 macOS Core Audio 管线重建时读取（Windows 走 teardown 重建）。
    #[cfg(target_os = "macos")]
    pub rate: u32,
    #[cfg(target_os = "macos")]
    pub channels: u16,
}

/// 组装"解码 → 下混(可选) → 攒块 → 跳静音 → 队列拼接 → 预读缓冲 → DSP 链 →
/// 限幅 → AB 循环"管线（不含 TimedSource 与输出 Sink）。
/// 共享模式：feed_decoder_chain 补 TimedSource 后 append sink；
/// 独占模式：链头直接作为 ExclusiveAudioFeed 音源（设备层对音源无感）。
/// native_multichannel：真时 >2ch 不下混原生直出（独占按源声道协商设备）。
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_gapless_chain<R>(
    reader: R,
    live_progress: &Arc<SharedProgress>,
    resume_from: Option<Duration>,
    balance_gain: f32,
    equalizer_rig: Arc<crate::player::equalizer::EqualizerHandle>,
    effect_rig: Arc<crate::player::sound_effect::SoundEffectHandle>,
    master_volume: Arc<AtomicU32>,
    origin_note: Option<String>,
    features: crate::player::types::PlaybackFeatures,
    native_multichannel: bool,
) -> Option<GaplessChain>
where
    R: Read + Seek + Send + Sync + 'static,
{
    let buffered_reader = BufReader::with_capacity(512 * 1024, reader);
    let decoded = Decoder::new(buffered_reader);
    if let Err(e) = &decoded {
        if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
            *reason = Some(match origin_note {
                Some(ctx) => format!("解码器初始化失败: {e}（{ctx}）"),
                None => format!("解码器初始化失败: {e}"),
            });
        }
        live_progress.start_failed.store(true, Ordering::Relaxed);
    }
    let Ok(source) = decoded else {
        return None;
    };
    let rate = source.sample_rate();
    let channels = source.channels();
    // 共享模式（native_multichannel=false）把 >2ch 在样本层折成立体声
    // （伪 6ch 全景声之类 rodio 不会自动下混，直接播会炸音）；
    // 独占管线模式可原生多声道直出（设备协商按源声道，失败由调用方回退）。
    let output_lanes: u32 =
        if channels > 2 && !native_multichannel { 2 } else { channels as u32 };
    live_progress.sample_rate.store(rate, Ordering::Relaxed);
    live_progress
        .channels
        .store(output_lanes, Ordering::Relaxed);

    // rodio 对某些容器会给出 u32::MAX 纳秒哨兵当作"未知时长"，这里识别为 0
    let duration_secs = source
        .total_duration()
        .map(|d| {
            if d.as_nanos() == u32::MAX as u128 {
                0.0
            } else {
                d.as_secs_f64()
            }
        })
        .unwrap_or(0.0);
    live_progress
        .total_duration_secs
        .store(duration_secs.to_bits(), Ordering::Relaxed);

    let offset = resume_from.unwrap_or(Duration::ZERO);
    let pre_skip = (offset.as_secs_f64() * rate as f64 * output_lanes as f64).round() as u64;
    live_progress
        .samples_played
        .store(pre_skip, Ordering::Relaxed);
    live_progress.skipped_samples.store(0, Ordering::Relaxed);
    if resume_from.is_none() {
        live_progress.visualizer.reset();
    }

    let f32_source = source.convert_samples::<f32>();
    let unified: Box<dyn Source<Item = f32> + Send> = if channels > 2 && !native_multichannel {
        crate::player::dolby_bridge::log_bridge(&format!(
            "多声道流下混: {channels}ch → 2ch @ {rate}Hz"
        ));
        Box::new(crate::player::channel_downmix::DownmixSource::new(
            f32_source, channels,
        ))
    } else {
        if channels > 2 {
            crate::player::dolby_bridge::log_bridge(&format!(
                "多声道原生直出: {channels}ch @ {rate}Hz"
            ));
        }
        Box::new(f32_source)
    };

    let offset_applied = unified.skip_duration(offset);

    // 无缝拼接管线：解码 → 攒块 → 跳过静音 → 队列拼接 → 预读缓冲，
    // 拼接发生时整条下游 DSP 链与输出流保持存活，只有采样来源切换。
    let skip_state = Arc::new(crate::player::silence_skip::SkipSilenceState::new(
        features.skip_silence_enabled,
        features.skip_threshold_db,
        features.skip_keep_ms,
        live_progress.skipped_samples.clone(),
    ));
    let slot = crate::player::queue_producer::new_next_slot();
    let transition = Arc::new(crate::player::queue_producer::TransitionState::new());
    let blocks =
        crate::player::buffered_source::SourceBlocks::new(offset_applied);
    let skipping = crate::player::silence_skip::SilenceSkipProducer::new(
        blocks,
        output_lanes as u16,
        rate,
        skip_state.clone(),
    );
    let queue = crate::player::queue_producer::QueueProducer::new(
        Box::new(skipping),
        rate,
        output_lanes as u16,
        (duration_secs > 0.0).then(|| Duration::from_secs_f64(duration_secs)),
        slot.clone(),
        transition.clone(),
    );
    let crossfade_ms = queue.crossfade_handle();
    crossfade_ms.store(features.crossfade_ms, Ordering::Relaxed);

    let watched = crate::player::buffered_source::BufferedSource::from_producer(
        Box::new(queue),
        rate,
        output_lanes as u16,
        (duration_secs > 0.0).then(|| Duration::from_secs_f64(duration_secs)),
        Some(live_progress.buffered.clone()),
    );

    let (leveled, handle) = VolumeNormalizer::new(watched, balance_gain, 100);

    let shaped = crate::player::equalizer::Equalizer::new(leveled, equalizer_rig);

    let flavored = crate::player::sound_effect::SoundEffectSource::new(shaped, effect_rig);

    let extended = crate::player::plugin_host::wrap(flavored);

    let gain_gated = crate::player::equalizer::UserVolumeSource::new(extended, master_volume);

    let safeguarded = crate::player::equalizer::ClipGuardSource::new(gain_gated);

    // AB 循环包装源：位置越过 B 点在音频拉取路径上原地回跳 A 点。
    let ab_gated = crate::player::ab_loop::AbLoopSource::new(
        safeguarded,
        live_progress.ab_loop.clone(),
        live_progress.clone(),
        transition.clone(),
    );

    Some(GaplessChain {
        head: Box::new(ab_gated),
        rig: GaplessRig {
            slot,
            transition,
            skip_state,
            crossfade_ms,
        },
        loudness: handle,
        #[cfg(target_os = "macos")]
        rate,
        #[cfg(target_os = "macos")]
        channels: output_lanes as u16,
    })
}

fn feed_decoder_chain<R>(
    reader: R,
    backend: &Option<SharedOutputBackend>,
    sink_slot: &mut Option<Sink>,
    live_progress: &Arc<SharedProgress>,
    resume_from: Option<Duration>,
    balance_gain: f32,
    loudness_slot: &mut Option<VolumeNormalizerHandle>,
    equalizer_rig: Arc<crate::player::equalizer::EqualizerHandle>,
    effect_rig: Arc<crate::player::sound_effect::SoundEffectHandle>,
    master_volume: Arc<AtomicU32>,
    origin_note: Option<String>,
    features: crate::player::types::PlaybackFeatures,
) -> Option<GaplessRig>
where
    R: Read + Seek + Send + Sync + 'static,
{
    let Some(backend) = backend else {
        return None;
    };
    *sink_slot = backend.create_sink().ok();

    let chain = build_gapless_chain(
        reader,
        live_progress,
        resume_from,
        balance_gain,
        equalizer_rig,
        effect_rig,
        master_volume,
        origin_note,
        features,
        // 共享模式维持 >2ch 下混立体声（输出设备为混音流）
        false,
    )?;

    let metered = TimedSource::new(
        chain.head,
        live_progress.samples_played.clone(),
        live_progress.visualizer.clone(),
    );
    *loudness_slot = Some(chain.loudness);

    if let Some(sink) = sink_slot {
        sink.append(metered);
        sink.set_volume(1.0);
        sink.play();
    }

    Some(chain.rig)
}

// 本地轨道的两种打开形态：普通明文 / QMC 加密需边读边解
pub(crate) enum DiskTrackHandle {
    Raw(File),
    Scrambled(crate::player::qmc2::QmcDecryptReader<File>),
}

impl Read for DiskTrackHandle {
    fn read(&mut self, target: &mut [u8]) -> std::io::Result<usize> {
        match self {
            DiskTrackHandle::Raw(file) => file.read(target),
            DiskTrackHandle::Scrambled(reader) => reader.read(target),
        }
    }
}

impl Seek for DiskTrackHandle {
    fn seek(&mut self, anchor: SeekFrom) -> std::io::Result<u64> {
        match self {
            DiskTrackHandle::Raw(file) => file.seek(anchor),
            DiskTrackHandle::Scrambled(reader) => reader.seek(anchor),
        }
    }
}

pub(crate) fn open_disk_track(track_path: &Path) -> Option<DiskTrackHandle> {
    let opened = File::open(track_path).ok()?;
    match crate::player::qmc2::detect_qmc_crypto(track_path) {
        Some(crypto) => Some(DiskTrackHandle::Scrambled(
            crate::player::qmc2::QmcDecryptReader::new(opened, crypto),
        )),
        None => Some(DiskTrackHandle::Raw(opened)),
    }
}

/// 本地文件的杜比透传桥：QMC 加密轨道先落成明文再送探，普通明文直接送探。
/// 探测命中 AC-4/EC-3 时交 ffmpeg 转 WAV；未命中返回 None 走常规解码路径。
pub(crate) fn bridge_local_file(
    path: &Path,
) -> Option<(
    Box<dyn crate::player::stream_cache::ReadSeek + Send + Sync + 'static>,
    crate::player::dolby_bridge::DolbyCodec,
)> {
    use crate::player::dolby_bridge::{bridge_if_dolby, materialize_plain_file, PlainTransform};
    let track_label = path.to_str()?;
    match crate::player::qmc2::detect_qmc_crypto(path) {
        Some(crypto) => {
            let plain_copy =
                materialize_plain_file(track_label, &PlainTransform::QmcCrypto(&crypto)).ok()?;
            let mut probe_handle = std::fs::File::open(&plain_copy).ok()?;
            bridge_if_dolby(
                &mut probe_handle,
                Some(plain_copy.to_str()?),
                track_label,
                &PlainTransform::None,
            )
        }
        None => {
            let mut probe_handle = std::fs::File::open(path).ok()?;
            bridge_if_dolby(
                &mut probe_handle,
                Some(track_label),
                track_label,
                &PlainTransform::None,
            )
        }
    }
}

/// 流式临时文件的杜比透传桥：reader 已携带解密后的明文流，直接送探；
/// 命中后按 state 的加密上下文转成明文交给 ffmpeg。
pub(crate) fn bridge_streaming_state(
    state: &crate::player::stream_cache::StreamingTempFileState,
    reader: &mut dyn crate::player::stream_cache::ReadSeek,
) -> Option<(
    Box<dyn crate::player::stream_cache::ReadSeek + Send + Sync + 'static>,
    crate::player::dolby_bridge::DolbyCodec,
)> {
    use crate::player::dolby_bridge::{bridge_if_dolby, PlainTransform};
    let decryption_key = state.ekey();
    let cenc_gate: Option<(String, crate::player::cenc::CencMetadata)> = if state
        .cenc_streaming
        .load(std::sync::atomic::Ordering::Relaxed)
    {
        let metadata = state
            .cenc_metadata
            .lock()
            .ok()
            .and_then(|meta| meta.clone());
        match (state.cek(), metadata) {
            (Some(key), Some(meta)) => Some((key, meta)),
            _ => None,
        }
    } else {
        None
    };
    // transform 的生命周期覆盖 bridge 调用；metadata 仅作门控（元数据解析完成前不进桥）
    if let Some((key, _)) = &cenc_gate {
        return bridge_if_dolby(reader, None, &state.path, &PlainTransform::Cenc(key));
    }
    if let Some(key) = &decryption_key {
        return bridge_if_dolby(reader, None, &state.path, &PlainTransform::QmcEkey(key));
    }
    bridge_if_dolby(
        reader,
        Some(&state.path),
        &state.path,
        &PlainTransform::None,
    )
}

// 起播：记录路径、清簿记，再按来源（本地/WebDAV/流式缓存）接上解码链。
// 返回本链的无缝播放装备（槽位/过渡/静音跳过状态），换链即作废旧装备。
#[allow(clippy::too_many_arguments)]
pub(super) fn handle_play(
    music_source: AudioSource,
    backend: &Option<SharedOutputBackend>,
    sink_slot: &mut Option<Sink>,
    active_file_path: &mut String,
    audible: &mut bool,
    live_progress: &Arc<SharedProgress>,
    begin_at_ms: Option<u64>,
    balance_gain: f32,
    loudness_slot: &mut Option<VolumeNormalizerHandle>,
    equalizer_rig: Arc<crate::player::equalizer::EqualizerHandle>,
    effect_rig: Arc<crate::player::sound_effect::SoundEffectHandle>,
    master_volume: Arc<AtomicU32>,
    features: crate::player::types::PlaybackFeatures,
) -> Option<GaplessRig> {
    *active_file_path = music_source.display_path();
    *audible = true;
    wipe_progress_bookkeeping(live_progress);

    if backend.is_none() {
        if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
            *reason = Some("未检测到可用的音频输出设备，请检查扬声器/耳机是否已连接".to_string());
        }
        live_progress.start_failed.store(true, Ordering::Relaxed);
        return None;
    }

    if let Some(sink) = sink_slot {
        sink.stop();
    }

    let resume_from = begin_at_ms.map(Duration::from_millis);

    crate::player::dolby_bridge::log_bridge(&format!(
        "handle_play: source={} path={}",
        match &music_source {
            AudioSource::LocalFile(_) => "LocalFile",
            AudioSource::RemoteWebDav(_) => "RemoteWebDav",
            AudioSource::StreamingTempFile(_) => "StreamingTempFile",
        },
        music_source.display_path()
    ));

    let mut rig: Option<GaplessRig> = None;
    match music_source {
        AudioSource::LocalFile(track) => {
            if let Some((wav_reader, codec)) = bridge_local_file(Path::new(&track)) {
                rig = feed_decoder_chain(
                    wav_reader,
                    backend,
                    sink_slot,
                    live_progress,
                    resume_from,
                    balance_gain,
                    loudness_slot,
                    equalizer_rig,
                    effect_rig,
                    master_volume,
                    Some(format!("dolby {} → wav", codec.as_str())),
                    features,
                );
            } else if let Some(track_handle) = open_disk_track(Path::new(&track)) {
                rig = feed_decoder_chain(
                    track_handle,
                    backend,
                    sink_slot,
                    live_progress,
                    resume_from,
                    balance_gain,
                    loudness_slot,
                    equalizer_rig,
                    effect_rig,
                    master_volume,
                    None,
                    features,
                );
            } else if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
                *reason = Some("本地音频文件打开失败".to_string());
                live_progress.start_failed.store(true, Ordering::Relaxed);
            }
        }
        AudioSource::RemoteWebDav(web_stream) => match RemoteRangeReader::new(web_stream) {
            Ok(track_handle) => {
                rig = feed_decoder_chain(
                    track_handle,
                    backend,
                    sink_slot,
                    live_progress,
                    resume_from,
                    balance_gain,
                    loudness_slot,
                    equalizer_rig,
                    effect_rig,
                    master_volume,
                    None,
                    features,
                )
            }
            Err(err) => {
                if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
                    *reason = Some(format!("远程流读取器构建失败: {err}"));
                }
                live_progress.start_failed.store(true, Ordering::Relaxed);
            }
        },
        AudioSource::StreamingTempFile(cache_state) => {
            match cache_state.new_reader_with_decryption() {
                Ok(mut track_handle) => {
                    let size = cache_state.downloaded_bytes();
                    let status = if cache_state.is_download_finished() {
                        if cache_state.download_complete.load(Ordering::Relaxed) {
                            "下载完成".to_string()
                        } else {
                            format!(
                                "下载失败: {}",
                                cache_state
                                    .download_error()
                                    .unwrap_or_else(|| "未知原因".to_string())
                            )
                        }
                    } else {
                        "下载中".to_string()
                    };
                    if let Some((wav_reader, codec)) =
                        bridge_streaming_state(&cache_state, &mut *track_handle)
                    {
                        rig = feed_decoder_chain(
                            wav_reader,
                            backend,
                            sink_slot,
                            live_progress,
                            resume_from,
                            balance_gain,
                            loudness_slot,
                            equalizer_rig,
                            effect_rig,
                            master_volume,
                            Some(format!(
                                "dolby {} → wav，已下载 {size} bytes",
                                codec.as_str()
                            )),
                            features,
                        );
                    } else {
                        rig = feed_decoder_chain(
                            track_handle,
                            backend,
                            sink_slot,
                            live_progress,
                            resume_from,
                            balance_gain,
                            loudness_slot,
                            equalizer_rig,
                            effect_rig,
                            master_volume,
                            Some(format!("已下载 {size} bytes，{status}")),
                            features,
                        );
                    }
                }
                Err(err) => {
                    if let Ok(mut reason) = live_progress.start_failed_reason.lock() {
                        *reason = Some(format!("流式临时文件读取器构建失败: {err}"));
                    }
                    live_progress.start_failed.store(true, Ordering::Relaxed);
                }
            }
        }
    }
    rig
}

// seek 失败后的重建路径：按当前来源重新打开并从目标位置续播。
// 返回 Some 表示整条链被重建（新无缝装备）；原地 seek 成功返回 None（装备不变）。
#[allow(clippy::too_many_arguments)]
pub(super) fn reposition_playhead(
    requested_time: f64,
    should_resume: bool,
    pending_id: u64,
    backend: &Option<SharedOutputBackend>,
    sink_slot: &mut Option<Sink>,
    active_file_path: &str,
    audible: &mut bool,
    live_progress: &Arc<SharedProgress>,
    app: &AppHandle,
    balance_gain: f32,
    loudness_slot: &mut Option<VolumeNormalizerHandle>,
    equalizer_rig: Arc<crate::player::equalizer::EqualizerHandle>,
    effect_rig: Arc<crate::player::sound_effect::SoundEffectHandle>,
    master_volume: Arc<AtomicU32>,
    remote_feed: Option<&RemoteStreamSource>,
    temp_file_feed: Option<&crate::player::stream_cache::StreamingTempFileState>,
    features: crate::player::types::PlaybackFeatures,
) -> Option<GaplessRig> {
    let landing = requested_time.max(0.0);
    let jump_target = Duration::from_secs_f64(landing);
    *audible = should_resume;
    live_progress.visualizer.reset();

    let mut rebuilt: Option<GaplessRig> = None;
    if let Some(sink) = sink_slot {
        match sink.try_seek(jump_target) {
            Ok(()) => {
                let at_target = samples_for_position(landing, live_progress);
                live_progress
                    .samples_played
                    .store(at_target, Ordering::Relaxed);
                // 位置换算回原曲时间轴：丢弃计数从零重算
                live_progress.skipped_samples.store(0, Ordering::Relaxed);

                if should_resume {
                    sink.play();
                } else {
                    sink.pause();
                }
            }
            Err(_) => {
                // rodio 拒绝原地 seek：整条解码链推倒重建，从目标位置起播
                sink.stop();

                let resume_from = Some(jump_target);
                if let Some(cache_state) = temp_file_feed {
                    match cache_state.new_reader_with_decryption() {
                        Ok(mut track_handle) => {
                            if let Some((wav_reader, codec)) =
                                bridge_streaming_state(cache_state, &mut *track_handle)
                            {
                                rebuilt = feed_decoder_chain(
                                    wav_reader,
                                    backend,
                                    sink_slot,
                                    live_progress,
                                    resume_from,
                                    balance_gain,
                                    loudness_slot,
                                    equalizer_rig,
                                    effect_rig,
                                    master_volume,
                                    Some(format!("dolby {} → wav（seek 重建）", codec.as_str())),
                                    features,
                                );
                            } else {
                                rebuilt = feed_decoder_chain(
                                    track_handle,
                                    backend,
                                    sink_slot,
                                    live_progress,
                                    resume_from,
                                    balance_gain,
                                    loudness_slot,
                                    equalizer_rig,
                                    effect_rig,
                                    master_volume,
                                    None,
                                    features,
                                );
                            }
                        }
                        Err(_) => {}
                    }
                } else if let Some(web_stream) = remote_feed.cloned() {
                    match RemoteRangeReader::new(web_stream) {
                        Ok(track_handle) => {
                            rebuilt = feed_decoder_chain(
                                track_handle,
                                backend,
                                sink_slot,
                                live_progress,
                                resume_from,
                                balance_gain,
                                loudness_slot,
                                equalizer_rig,
                                effect_rig,
                                master_volume,
                                None,
                                features,
                            )
                        }
                        Err(_) => {}
                    }
                } else if !active_file_path.is_empty() {
                    if let Some((wav_reader, codec)) =
                        bridge_local_file(Path::new(active_file_path))
                    {
                        rebuilt = feed_decoder_chain(
                            wav_reader,
                            backend,
                            sink_slot,
                            live_progress,
                            resume_from,
                            balance_gain,
                            loudness_slot,
                            equalizer_rig,
                            effect_rig,
                            master_volume,
                            Some(format!("dolby {} → wav（seek 重建）", codec.as_str())),
                            features,
                        );
                    } else if let Some(track_handle) = open_disk_track(Path::new(active_file_path))
                    {
                        rebuilt = feed_decoder_chain(
                            track_handle,
                            backend,
                            sink_slot,
                            live_progress,
                            resume_from,
                            balance_gain,
                            loudness_slot,
                            equalizer_rig,
                            effect_rig,
                            master_volume,
                            None,
                            features,
                        );
                    }
                }

                if !should_resume {
                    if let Some(fresh_sink) = sink_slot {
                        fresh_sink.pause();
                    }
                }
            }
        }
    } else {
        // 没有 sink 可 seek 时仅校准计数，保证进度条不回跳
        let at_target = samples_for_position(landing, live_progress);
        live_progress
            .samples_played
            .store(at_target, Ordering::Relaxed);
        live_progress.skipped_samples.store(0, Ordering::Relaxed);
    }

    let _ = app.emit(
        "seek_completed",
        SeekCompletedPayload {
            request_id: pending_id,
            time: landing,
        },
    );
    rebuilt
}

// 每个轮询节拍巡检一次网络缓冲健康度：断流压停、来数放行、广播缓冲状态
use super::runtime::{samples_for_position, wipe_progress_bookkeeping};
use crate::player::loudness::{VolumeNormalizer, VolumeNormalizerHandle};
use crate::player::output::shared::SharedOutputBackend;
use crate::player::output::OutputBackend;
use crate::player::types::{AudioSource, SeekCompletedPayload, SharedProgress, TimedSource};
use crate::remote::cache::RemoteStreamSource;
use rodio::{Decoder, Sink, Source};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
