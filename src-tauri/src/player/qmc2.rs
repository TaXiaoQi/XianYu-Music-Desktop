// qmc2 shim：QMC 解密唯一实现在共享 core（xianyu_core::player::qmc2），
// 端侧此文件仅做 re-export，供 player/source_pipeline.rs、dolby_bridge.rs 等调用。
pub use xianyu_core::player::qmc2::*;
