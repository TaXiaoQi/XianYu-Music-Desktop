// 歌词后端门面。
// 解析 / 语义 / 轨道聚类实现已收敛到共享 Core（xianyu_core::music::lyrics），
// 本文件仅保留桌面端既有公开导出路径，冻结契约类型与入口签名保持不变。

#[allow(unused_imports)]
pub use xianyu_core::music::lyrics::{
    build_lyric_document, build_structured_lyrics_payload, lyric_document_to_semantic_lines,
    semantic_line_to_lyric_line, ClassificationConfidence, DominantScript, ExplicitLineRole,
    LineScriptProfile, LyricDocument, LyricDocumentMetadata, LyricIssue, LyricLinePayload,
    LyricTimingMode, LyricTrack, LyricTrackAttachment, LyricTrackLine, LyricTrackRole,
    LyricTrackScores, LyricTrackSourceFormat, LyricWordPayload, LyricsMeta, ParsedLine,
    ParsedLineSourceFormat, ParsedWord, SemanticLine, StructuredLyricsPayload,
};
