// DSD / DoP 播放 shim：DSF/DFF 头解析（含 fmt 块解析修复与 block_size u64
// 规范修正）、parse_dsd_info 分派、DoP 采样率换算与 DopStreamSource 统一在
// 共享 core（xianyu_core::player::dsd_dop），端侧仅 re-export，公开入口
// 路径保持不变（wasapi/coreaudio 独占输出走同一实现）。
pub use xianyu_core::player::dsd_dop::*;
