// DSP 基础原语 shim：Biquad / OnePole / AllPass / DelayLine / DcBlocker /
// SmoothedValue / EnvelopeFollower / Lfo 与 db_to_gain / gain_to_db /
// soft_clip 统一在共享 core（xianyu_core::player::sound_effect::dsp）。
// 端侧原拆分文件（controls.rs / filters.rs）已并入 Core 单点，仅 re-export，
// 公开入口路径保持不变。
pub use xianyu_core::player::sound_effect::dsp::*;
