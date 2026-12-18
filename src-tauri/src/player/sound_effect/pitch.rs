// 变调变速 shim：PitchRateProcessor（cubic 重采样 / 改 sample_rate /
// 保音高相位声码器三模式）统一在共享 core
// （xianyu_core::player::sound_effect::pitch + phase_vocoder，自本端完整
// 下沉），端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::player::sound_effect::pitch::*;
