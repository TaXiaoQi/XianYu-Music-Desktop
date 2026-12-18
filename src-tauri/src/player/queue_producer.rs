// 无缝拼接生产者 shim：QueueProducer / PreparedSource / NextSlot /
// TransitionState / can_splice / new_next_slot / BlockProducer 实现统一在
// 共享 core（xianyu_core::player::queue_producer），端侧仅 re-export，
// 公开入口路径保持不变。
pub use xianyu_core::player::queue_producer::*;
