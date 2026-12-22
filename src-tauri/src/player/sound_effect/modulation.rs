// modulation 音效处理统一在共享 core（xianyu_core::player::sound_effect::modulation）。
// 桌面端只保留公开路径 re-export，rodio 播放适配仍在本端 source.rs。
pub use xianyu_core::player::sound_effect::modulation::*;
