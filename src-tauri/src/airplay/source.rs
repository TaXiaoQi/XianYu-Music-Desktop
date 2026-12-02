//! 会话数据源：MediaPayload → PCM(44100Hz / 2ch / i16 交织)。
//!
//! - 本地文件：std::fs::File 直读（symphonia MediaSource 原生支持 Seek）。
//! - 在线歌（本机 mv_stream_proxy 地址 http://127.0.0.1:<port>/...）与其他
//!   http(s) 直链：reqwest blocking 流式拉取，边读边缓存到内存，支持前向
//!   Seek（Content-Length 已知时完全可 Seek，供 mp4 等容器回跳）。
//!
//! 解码统一走 symphonia（项目已有全 codec 特性），输出经声道折混 + 线性
//! 重采样到 44100Hz / 2ch / i16。
//!
//! 由 raop.rs `push_media` 消费：本地文件与远程直链统一经 `PcmSource`
//! 解码到 AirPlay 推流所需的固定格式（44100Hz / 2ch / i16 交织）。

use crate::dlna::types::MediaPayload;
use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, Track};
use symphonia::core::io::{MediaSource, MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

/// 解码源输入描述。
#[derive(Debug, Clone)]
pub enum SourceInput {
    /// 本地文件路径。
    LocalFile(String),
    /// http(s) URL（含可选防盗链头）。在线歌为本机代理地址。
    Url { url: String, headers: BTreeMap<String, String> },
}

impl SourceInput {
    /// 从 DLNA MediaPayload 转换（本地路径 / 远程 URL；cover/lyric 载荷不支持）。
    pub fn from_media(media: &MediaPayload) -> Result<SourceInput, String> {
        match media {
            MediaPayload::LocalFile { path } => Ok(SourceInput::LocalFile(path.clone())),
            MediaPayload::Remote { url, headers, .. } => Ok(SourceInput::Url {
                url: url.clone(),
                headers: headers.clone(),
            }),
            _ => Err("AirPlay 不支持该媒体载荷类型（仅本地文件/远程 URL）".to_string()),
        }
    }
}

/// reqwest blocking 流式源：边读边缓存，支持 Seek（前向拉取 / 已知全长回跳）。
struct HttpCachedSource {
    resp: Option<reqwest::blocking::Response>,
    cache: Vec<u8>,
    pos: u64,
    total: Option<u64>,
}

impl HttpCachedSource {
    fn open(url: &str, headers: &BTreeMap<String, String>) -> Result<Self, String> {
        let client = crate::netproxy::blocking_client_builder()
            .connect_timeout(std::time::Duration::from_secs(8))
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .map_err(|e| format!("HTTP client 构建失败: {e}"))?;
        let mut req = client.get(url);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        // 本机代理地址不带 Referer 等外发校验头也没关系；Range 探测省略，
        // 直接整流式读取（与播放链的流缓存行为一致）。
        let resp = req.send().map_err(|e| format!("拉取音频流失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("拉取音频流失败: HTTP {}", resp.status()));
        }
        let total = resp.content_length();
        Ok(HttpCachedSource {
            resp: Some(resp),
            cache: Vec::new(),
            pos: 0,
            total,
        })
    }

    /// 确保缓存覆盖到 pos（前向读取）。
    fn ensure_cached(&mut self) -> Result<(), String> {
        while self.pos as usize >= self.cache.len() {
            let resp = self
                .resp
                .as_mut()
                .ok_or_else(|| "音频流已结束".to_string())?;
            let mut chunk = [0u8; 64 * 1024];
            let n = resp.read(&mut chunk).map_err(|e| format!("读取音频流失败: {e}"))?;
            if n == 0 {
                self.resp = None;
                return Err("音频流已结束".to_string());
            }
            self.cache.extend_from_slice(&chunk[..n]);
        }
        Ok(())
    }
}

impl Read for HttpCachedSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.pos as usize >= self.cache.len() {
            self.ensure_cached().map_err(std::io::Error::other)?;
            if self.pos as usize >= self.cache.len() {
                return Ok(0); // 真 EOF
            }
        }
        let start = self.pos as usize;
        let end = (start + buf.len()).min(self.cache.len());
        let n = end - start;
        buf[..n].copy_from_slice(&self.cache[start..end]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for HttpCachedSource {
    fn seek(&mut self, target: SeekFrom) -> std::io::Result<u64> {
        let new_pos = match target {
            SeekFrom::Start(n) => n as i64,
            SeekFrom::Current(d) => self.pos as i64 + d,
            SeekFrom::End(d) => match self.total {
                Some(t) => t as i64 + d,
                None => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::Unsupported,
                        "流长度未知，不支持 End 定位",
                    ))
                }
            },
        };
        if new_pos < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "seek 到负偏移",
            ));
        }
        self.pos = new_pos as u64;
        // 前向拉取补齐缓存（回跳目标已在缓存内则直接命中）
        if self.pos as usize >= self.cache.len() {
            self.ensure_cached().map_err(std::io::Error::other)?;
        }
        Ok(self.pos)
    }
}

impl MediaSource for HttpCachedSource {
    fn is_seekable(&self) -> bool {
        // 已知全长 → 完全可 seek；未知长度仍可前向（Probe 检测头字节足够）
        true
    }
    fn byte_len(&self) -> Option<u64> {
        self.total
    }
}

/// 线性重采样器（任意源采样率 → 44100）+ 声道折混（→ 2ch）状态。
struct Resampler {
    /// 输入推进步长（源采样率 / 44100）。
    step: f64,
    /// 下一个输出帧对应的输入位置（样本单位）。
    pos: f64,
    /// 交织立体声 f32 缓冲。
    buf: Vec<f32>,
}

impl Resampler {
    fn new(src_rate: u32) -> Resampler {
        Resampler {
            step: (src_rate.max(1) as f64) / 44100.0,
            pos: 0.0,
            buf: Vec::with_capacity(65536),
        }
    }

    /// 压入一批交织立体声样本。
    fn push(&mut self, interleaved: &[f32]) {
        self.buf.extend_from_slice(interleaved);
    }

    /// 缓冲中已就绪的输入帧数。
    fn available_frames(&self) -> usize {
        self.buf.len() / 2
    }

    /// 拉取至多 `want` 个输出帧写入 out（交织 i16），返回实际帧数。
    fn take_frames(&mut self, out: &mut [i16], want: usize) -> usize {
        let mut produced = 0usize;
        for k in 0..want {
            let target = self.pos + self.step * k as f64;
            let idx = target.floor() as usize;
            let frac = (target - idx as f64) as f32;
            // 需要输入样本 idx 与 idx+1
            if idx + 1 >= self.available_frames() {
                break;
            }
            for ch in 0..2 {
                let a = self.buf[idx * 2 + ch];
                let b = self.buf[(idx + 1) * 2 + ch];
                let v = a + (b - a) * frac;
                out[k * 2 + ch] = (v.clamp(-1.0, 1.0) * 32767.0) as i16;
            }
            produced = k + 1;
        }
        if produced > 0 {
            // 消费到 produced-1 帧结束对应的输入位置
            self.pos += self.step * produced as f64;
            let consumed = self.pos.floor() as usize;
            let drain = consumed.min(self.available_frames());
            self.buf.drain(..drain * 2);
            self.pos -= drain as f64;
        }
        produced
    }
}

/// PCM 解码源：symphonia → f32 → 折混 2ch → 重采样 44100 → i16。
pub struct PcmSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::Decoder>,
    track_id: u32,
    /// 首包解码后按实际 spec 构建（SampleBuffer 需要有效 SignalSpec）。
    sample_buf: Option<SampleBuffer<f32>>,
    /// sample_buf 当前容量对应的帧数（更大帧数的包需要重建）。
    sample_buf_frames: u64,
    resampler: Resampler,
    eof: bool,
    /// 源采样率（首包解码后确定，0 = 未确定）。
    src_rate: u32,
}

impl PcmSource {
    /// 打开源并初始化解码器。
    ///
    /// 前置冷门/杜比格式桥：symphonia 不认识的容器（dsf/dff/ape/wv、
    /// AC-4/EC-3 m4a）先经 format_bridge 转成标准 WAV 再走常规解码。
    pub fn open(input: &SourceInput) -> Result<PcmSource, String> {
        match input {
            SourceInput::LocalFile(path) => {
                if let Some(wav) = super::format_bridge::bridge_local(path)? {
                    return Self::open_direct(&SourceInput::LocalFile(
                        wav.to_string_lossy().into_owned(),
                    ));
                }
                Self::open_direct(input)
            }
            SourceInput::Url { url, headers } => {
                if let Some(wav) = super::format_bridge::bridge_url(url, headers)? {
                    return Self::open_direct(&SourceInput::LocalFile(
                        wav.to_string_lossy().into_owned(),
                    ));
                }
                Self::open_direct(input)
            }
        }
    }

    /// 常规打开路径（无桥介入）。
    fn open_direct(input: &SourceInput) -> Result<PcmSource, String> {
        let mut hint = Hint::new();
        let src: Box<dyn MediaSource> = match input {
            SourceInput::LocalFile(path) => {
                let file = std::fs::File::open(path)
                    .map_err(|e| format!("打开本地文件失败 ({path}): {e}"))?;
                if let Some(ext) = std::path::Path::new(path)
                    .extension()
                    .and_then(|e| e.to_str())
                {
                    hint.with_extension(ext);
                }
                Box::new(file)
            }
            SourceInput::Url { url, headers } => {
                let cached = Box::new(HttpCachedSource::open(url, headers)?);
                // 从 URL 猜扩展名提示（本机代理路径无扩展名，交给 Probe 嗅探）
                let clean = url.split('?').next().unwrap_or(url.as_str());
                let name = clean.rsplit('/').next().unwrap_or("");
                if let Some((_, ext)) = name.rsplit_once('.') {
                    hint.with_extension(ext);
                }
                cached
            }
        };
        let mss = MediaSourceStream::new(src, MediaSourceStreamOptions::default());

        let probe = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions::default(),
                &MetadataOptions::default(),
            )
            .map_err(|e| format!("音频格式探测失败: {e}"))?;

        let track: &Track = probe
            .format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| "未找到音频轨".to_string())?;
        let track_id = track.id;
        let decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
            .map_err(|e| format!("解码器初始化失败: {e}"))?;

        Ok(PcmSource {
            format: probe.format,
            decoder,
            track_id,
            sample_buf: None,
            sample_buf_frames: 0,
            resampler: Resampler::new(44100), // 首包后按实际源率重建
            eof: false,
            src_rate: 0,
        })
    }

    /// 定位到指定秒数（symphonia 时间 seek，随后冲掉解码器状态）。
    pub fn seek(&mut self, secs: f64) -> Result<(), String> {
        let secs = secs.max(0.0);
        let time = Time {
            seconds: secs.floor() as u64,
            frac: secs.fract(),
        };
        self.format
            .seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time,
                    track_id: Some(self.track_id),
                },
            )
            .map_err(|e| format!("seek 失败: {e}"))?;
        self.decoder.reset();
        self.resampler = Resampler::new(self.src_rate.max(1));
        self.eof = false;
        Ok(())
    }

    /// 从下一个包解码并压入重采样缓冲。
    fn pull_packet(&mut self) -> Result<bool, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(SymphoniaError::IoError(ref e))
                    if e.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    return Ok(false) // EOF
                }
                Err(SymphoniaError::ResetRequired) => return Ok(false),
                Err(e) => return Err(format!("读取音频包失败: {e}")),
            };
            if packet.track_id() != self.track_id {
                continue; // 跳过非音频轨
            }
            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    let spec = *decoded.spec();
                    let rate = spec.rate;
                    let channels = spec.channels.count();
                    if self.src_rate == 0 && rate > 0 {
                        self.src_rate = rate;
                        self.resampler = Resampler::new(rate);
                    }
                    // 按包实际帧数构建样本缓冲（容量不足时重建；字段级借用，
                    // decoded 仍借用 self.decoder，不能经 &mut self 方法）
                    let frames = decoded.frames() as u64;
                    if self.sample_buf.is_none() || self.sample_buf_frames < frames {
                        self.sample_buf = Some(SampleBuffer::<f32>::new(frames, spec));
                        self.sample_buf_frames = frames;
                    }
                    let buf = self.sample_buf.as_mut().unwrap();
                    buf.copy_interleaved_ref(decoded);
                    let samples = buf.samples().to_vec();
                    // 声道折混到 2ch
                    self.resampler.push(&mixdown_to_stereo(&samples, channels));
                    return Ok(true);
                }
                Err(SymphoniaError::DecodeError(_)) => continue, // 坏包跳过
                Err(e) => return Err(format!("解码失败: {e}")),
            }
        }
    }

    /// 填充一包 PCM：out 长度 = want_frames × 2（交织 i16）。
    /// 返回实际填充的帧数（EOF 时补零并返回 want_frames 以维持节拍，
    /// 由上层按 position/duration 自行收尾）。
    pub fn read_frames(&mut self, out: &mut [i16], want_frames: usize) -> Result<usize, String> {
        debug_assert_eq!(out.len(), want_frames * 2);
        let mut filled = self.resampler.take_frames(out, want_frames);
        while filled < want_frames && !self.eof {
            match self.pull_packet() {
                Ok(true) => {
                    filled += self.resampler.take_frames(
                        &mut out[filled * 2..],
                        want_frames - filled,
                    );
                }
                Ok(false) => self.eof = true,
                Err(e) => {
                    self.eof = true;
                    eprintln!("[airplay] 源读取错误（截断收尾）: {e}");
                }
            }
        }
        if self.eof {
            // 补零维持 RTP 节拍（约 8ms 尾部静音，无感）
            for s in out[filled * 2..].iter_mut() {
                *s = 0;
            }
            return Ok(want_frames);
        }
        Ok(filled)
    }

    pub fn is_eof(&self) -> bool {
        self.eof
    }
}

/// 交织 f32 → 立体声折混：2ch 直通、1ch 复制、>2ch 附加声道 0.5 权重折入左右。
fn mixdown_to_stereo(samples: &[f32], channels: usize) -> Vec<f32> {
    match channels.max(1) {
        2 => samples.to_vec(),
        1 => samples.iter().flat_map(|&s| [s, s]).collect(),
        n => {
            let mut out = Vec::with_capacity((samples.len() / n) * 2);
            for frame in samples.chunks_exact(n) {
                let mut l = frame[0];
                let mut r = frame[1];
                for (i, &s) in frame.iter().enumerate().skip(2) {
                    if i % 2 == 0 {
                        l += 0.5 * s;
                    } else {
                        r += 0.5 * s;
                    }
                }
                out.push(l);
                out.push(r);
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 线性重采样：48k → 44.1k 输出长度比例正确、波形峰值保持。
    #[test]
    fn resampler_ratio() {
        let mut rs = Resampler::new(48000);
        // 480 帧输入（48000Hz 下 10ms）→ 441 帧（44100Hz 下 10ms）
        let input: Vec<f32> = (0..480)
            .flat_map(|i| {
                let v = ((i as f32) * 0.01).clamp(-1.0, 1.0);
                [v, v]
            })
            .collect();
        rs.push(&input);
        let mut out = vec![0i16; 441 * 2];
        let got = rs.take_frames(&mut out, 441);
        assert!(got >= 440 && got <= 442, "got {got}");
        // 单调递增波形不被重采样破坏
        let mut prev = -32768i16;
        let mut monotonic = true;
        for s in out.iter().step_by(2) {
            if *s < prev {
                monotonic = false;
                break;
            }
            prev = *s;
        }
        assert!(monotonic);
    }

    /// 同采样率（44100）重采样应为 1:1 直通。
    #[test]
    fn resampler_identity() {
        let mut rs = Resampler::new(44100);
        let input: Vec<f32> = (0..1000)
            .flat_map(|i| {
                let v = if i % 2 == 0 { 0.5 } else { -0.5 };
                [v, v]
            })
            .collect();
        rs.push(&input);
        let mut out = vec![0i16; 500 * 2];
        let got = rs.take_frames(&mut out, 500);
        assert_eq!(got, 500);
        assert_eq!(out[0], 16383); // 0.5 * 32767
    }

    /// 声道折混：1ch 复制；3ch 折入左右。
    #[test]
    fn mixdown() {
        let mono = mixdown_to_stereo(&[0.5, -0.5], 1);
        assert_eq!(mono, vec![0.5, 0.5, -0.5, -0.5]);
        let tri = mixdown_to_stereo(&[0.4, 0.2, 0.4], 3);
        assert!((tri[0] - 0.6).abs() < 1e-6); // L = 0.4 + 0.5*0.4
        assert!((tri[1] - 0.2).abs() < 1e-6); // R = 0.2
    }
}
