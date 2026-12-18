// 混响 rack shim：Freeverb 算法路径（8 梳状 + 4 全通 + 早期反射 + 5 参预设，
// 含尾音长度倍率 scale）与 FFT 卷积混响引擎（ReverbKind::Convolution）统一在
// 共享 core（xianyu_core::player::sound_effect::reverb + convolution，自本端
// 完整下沉），端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::player::sound_effect::reverb::*;
