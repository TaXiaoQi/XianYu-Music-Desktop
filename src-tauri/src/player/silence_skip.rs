// 跳过静音生产者 shim：SilenceSkipProducer / SkipSilenceState /
// normalize_skip_params / db_to_linear 统一在共享 core
// （xianyu_core::player::silence_skip，含缓冲复用的零分配优化实现），
// 端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::player::silence_skip::*;
