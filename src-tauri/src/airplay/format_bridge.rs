//! 冷门格式桥（dsd/ape/wv + mp4 杜比音轨）：AirPlay 推流前的统一转码入口。
//!
//! symphonia 不支持 DSD(DSF/DFF)、Monkey's Audio(APE)、WavPack(WV)；杜比
//! AC-4/EC-3 的 m4a 同样无法解码。本模块在 `PcmSource::open` 前置探测容器
//! 魔数，命中后复用 dolby_bridge 的「随包 ffmpeg CLI → 标准 WAV」管线
//! （强制 44100Hz / 2ch / pcm_s16le，与 AirPlay 推流格式一致），未命中的
//! 输入零介入。
//!
//! 取舍：qmc/ncm 远程加密直链维持跳过（本层拿不到 ekey，ffmpeg 无解密实现）；
//! 本地 qmc2 文件经 `qmc2::detect_qmc_crypto` 明文化后可推流。

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::player::dolby_bridge;

/// ffmpeg 输出参数：强制 44.1k/2ch（DSD 解出的 PCM 可达 MHz 级，不降率
/// 会让 WAV 临时文件爆炸且下游重采样白做；AirPlay 固定 44.1k/2ch）。
pub(crate) const EXOTIC_FFMPEG_ARGS: &[&str] = &["-ar", "44100", "-ac", "2"];
/// 与 dolby 桥一致的转码时限（DSD128 级 4 分钟曲余量足够）。
const TRANSCODE_DEADLINE_SECS: u64 = 90;

/// 探测命中的冷门编码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExoticCodec {
    /// DSD 流文件（Sony DSF）
    Dsf,
    /// DSD 流文件（Philips DFF / DSDIFF）
    Dff,
    /// Monkey's Audio
    Ape,
    /// WavPack
    Wv,
}

impl ExoticCodec {
    pub fn as_str(&self) -> &'static str {
        match self {
            ExoticCodec::Dsf => "dsf",
            ExoticCodec::Dff => "dff",
            ExoticCodec::Ape => "ape",
            ExoticCodec::Wv => "wv",
        }
    }
}

/// 容器魔数探测：以文件头为准（远程直链 URL 无可靠扩展名），
/// 扩展名仅作辅助提示。头部不足 4 字节视为未命中。
pub fn probe_exotic(head: &[u8], ext: Option<&str>) -> Option<ExoticCodec> {
    if head.len() >= 4 {
        // DFF 头是 'FRM8'（64 位 DSDIFF 容器），DSF 头是 'DSD '，APE 是 'MAC '，
        // WavPack 是 'wvpk'
        match &head[0..4] {
            b"DSD " => return Some(ExoticCodec::Dsf),
            b"FRM8" => return Some(ExoticCodec::Dff),
            b"MAC " => return Some(ExoticCodec::Ape),
            b"wvpk" => return Some(ExoticCodec::Wv),
            _ => {}
        }
    }
    // 魔数未命中时扩展名不单独判定（远程直链扩展名不可信；本地直开的
    // 非常规文件必然魔数合法）——保持零误判。
    let _ = ext;
    None
}

/// mp4 容器头判定（ftyp box：size(4) + 'ftyp'）。
fn is_mp4_head(head: &[u8]) -> bool {
    head.len() >= 8 && &head[4..8] == b"ftyp"
}

/// 读取文件头（不足 16 字节的短文件按实际长度返回）。
fn read_head(path: &Path) -> Result<Vec<u8>, String> {
    let mut f =
        std::fs::File::open(path).map_err(|e| format!("打开本地文件失败 ({path:?}): {e}"))?;
    let mut head = Vec::with_capacity(16);
    let _ = f.take(16).read_to_end(&mut head);
    Ok(head)
}

/// 本地文件 qmc2 检测：命中则落明文临时文件，未命中返回原路径。
fn qmc_plain_if_needed(path: &str) -> Result<PathBuf, String> {
    match crate::player::qmc2::detect_qmc_crypto(Path::new(path)) {
        Some(crypto) => dolby_bridge::materialize_plain_file(path, &dolby_bridge::PlainTransform::QmcCrypto(&crypto)),
        None => Ok(PathBuf::from(path)),
    }
}

/// 本地文件桥：命中冷门/杜比容器时返回 WAV 临时文件路径，未命中返回 None。
pub(crate) fn bridge_local(path: &str) -> Result<Option<PathBuf>, String> {
    let head = read_head(Path::new(path))?;
    if head.len() < 8 {
        return Ok(None);
    }
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if let Some(codec) = probe_exotic(&head, ext.as_deref()) {
        let plain = qmc_plain_if_needed(path)?;
        let wav = dolby_bridge::ffmpeg_transcode_to_wav(
            &plain,
            codec.as_str(),
            "xy_airplay_bridge.wav",
            EXOTIC_FFMPEG_ARGS,
            TRANSCODE_DEADLINE_SECS,
        )?;
        if plain != PathBuf::from(path) {
            let _ = std::fs::remove_file(&plain);
        }
        return Ok(Some(wav));
    }
    if is_mp4_head(&head) {
        let mut r = std::io::BufReader::new(
            std::fs::File::open(path).map_err(|e| format!("打开本地文件失败 ({path}): {e}"))?,
        );
        if let Some(codec) = dolby_bridge::probe_mp4_dolby_codec(&mut r) {
            let plain = qmc_plain_if_needed(path)?;
            let wav = dolby_bridge::ffmpeg_transcode_to_wav(
                &plain,
                codec.as_str(),
                "xy_airplay_bridge.wav",
                &[],
                TRANSCODE_DEADLINE_SECS,
            )?;
            if plain != PathBuf::from(path) {
                let _ = std::fs::remove_file(&plain);
            }
            return Ok(Some(wav));
        }
    }
    Ok(None)
}

/// 远程直链轻量头探测：Range 取前 16 字节（服务器忽略 Range 返回 200 时
/// 放弃桥接，交回常规流式路径，仅浪费一次 16 字节请求）。
fn probe_url_head(
    url: &str,
    headers: &std::collections::BTreeMap<String, String>,
) -> Result<Option<Vec<u8>>, String> {
    let client = crate::netproxy::blocking_client_builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client 构建失败: {e}"))?;
    let mut req = client.get(url).header("Range", "bytes=0-15");
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let resp = req.send().map_err(|e| format!("探测音频头失败: {e}"))?;
    if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        // 200 = 服务器不支持 Range（响应是完整流，body 弃之）；4xx/5xx 同样放行常规路径
        return Ok(None);
    }
    let mut head = Vec::with_capacity(16);
    let n = resp
        .take(16)
        .read(&mut head)
        .map_err(|e| format!("读取音频头失败: {e}"))?;
    head.truncate(n);
    Ok(Some(head))
}

/// 远程直链完整下载到临时文件（流式写盘，不整驻内存）。
fn download_url_to_temp(
    url: &str,
    headers: &std::collections::BTreeMap<String, String>,
    ext: &str,
) -> Result<PathBuf, String> {
    let client = crate::netproxy::blocking_client_builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client 构建失败: {e}"))?;
    let mut req = client.get(url);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let mut resp = req.send().map_err(|e| format!("拉取音频流失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("拉取音频流失败: HTTP {}", resp.status()));
    }
    let path = temp_download_path(ext);
    let mut file = std::fs::File::create(&path)
        .map_err(|e| format!("创建转码临时文件失败: {e}"))?;
    std::io::copy(&mut resp, &mut file).map_err(|e| format!("下载音频流失败: {e}"))?;
    Ok(path)
}

/// URL 下载临时文件路径（固定名复用，与 dolby 桥 preferred_temp 同策略）。
fn temp_download_path(ext: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("xy_airplay_bridge");
    let _ = std::fs::create_dir_all(&dir);
    let p = dir.join(format!("xy_airplay_src.{ext}"));
    if p.exists() {
        let _ = std::fs::remove_file(&p);
    }
    p
}

/// 远程直链桥：命中冷门/杜比容器时返回 WAV 临时文件路径，未命中返回 None。
pub(crate) fn bridge_url(
    url: &str,
    headers: &std::collections::BTreeMap<String, String>,
) -> Result<Option<PathBuf>, String> {
    let head = match probe_url_head(url, headers)? {
        Some(h) if h.len() >= 8 => h,
        _ => return Ok(None),
    };
    let codec = probe_exotic(&head, None);
    let mp4 = is_mp4_head(&head);
    if codec.is_none() && !mp4 {
        return Ok(None);
    }
    let ext = codec.map(|c| c.as_str()).unwrap_or("m4a");
    let src = download_url_to_temp(url, headers, ext)?;
    let result = if let Some(codec) = codec {
        dolby_bridge::ffmpeg_transcode_to_wav(
            &src,
            codec.as_str(),
            "xy_airplay_bridge.wav",
            EXOTIC_FFMPEG_ARGS,
            TRANSCODE_DEADLINE_SECS,
        )
        .map(Some)
    } else {
        let mut r =
            std::io::BufReader::new(std::fs::File::open(&src).map_err(|e| e.to_string())?);
        match dolby_bridge::probe_mp4_dolby_codec(&mut r) {
            Some(codec) => dolby_bridge::ffmpeg_transcode_to_wav(
                &src,
                codec.as_str(),
                "xy_airplay_bridge.wav",
                &[],
                TRANSCODE_DEADLINE_SECS,
            )
            .map(Some),
            None => Ok(None),
        }
    };
    if result.is_err() || result.as_ref().ok().and_then(|v| v.as_ref()).is_none() {
        // 下载源仅探测用，未转码成功则清理（WAV 由固定名策略复用）
        let _ = std::fs::remove_file(&src);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_exotic_detects_magics() {
        assert_eq!(probe_exotic(b"DSD ", None), Some(ExoticCodec::Dsf));
        assert_eq!(probe_exotic(b"FRM8", None), Some(ExoticCodec::Dff));
        assert_eq!(probe_exotic(b"MAC ", None), Some(ExoticCodec::Ape));
        assert_eq!(probe_exotic(b"wvpk", None), Some(ExoticCodec::Wv));
    }

    #[test]
    fn probe_exotic_rejects_common_containers() {
        assert_eq!(probe_exotic(b"fLaC", None), None);
        assert_eq!(probe_exotic(b"RIFF", None), None);
        assert_eq!(probe_exotic(b"\x00\x00\x00 ftyp", None), None);
        // qmc 密文头（整体乱码，不含已知魔数）
        assert_eq!(probe_exotic(&[0x3c, 0xb6, 0x92, 0xdf], None), None);
        // 短头不 panic
        assert_eq!(probe_exotic(b"DS", None), None);
    }

    #[test]
    fn exotic_args_forced_44k_stereo() {
        assert_eq!(EXOTIC_FFMPEG_ARGS, &["-ar", "44100", "-ac", "2"]);
    }
}
