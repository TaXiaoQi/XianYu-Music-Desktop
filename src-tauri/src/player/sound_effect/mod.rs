// convolution / phase_vocoder / wsola 不再单列模块：卷积引擎与相位声码器
// 已并入 Core（xianyu_core::sound_effect::{convolution,phase_vocoder}），
// 由 reverb/pitch shim 引用；wsola 为无消费者死代码，直接移除。
// 音效引擎模块组织：参数类型与处理源已拆分为独立文件。
pub mod params;
pub mod source;
#[cfg(test)] mod tests;
pub mod channel; // 声道处理
pub mod dynamics; // 动态范围处理
pub mod modulation; // 调制类效果
pub mod pitch; // 变调
pub mod reverb; // 混响
pub mod shaper; // 失真整形
pub mod spatial; // 空间音频
// controls / filters 已并入 Core 的 dsp 单点（xianyu_core::sound_effect::dsp），
// 端侧 dsp.rs 仅 re-export，不再单列模块。
pub mod dsp; // DSP 基础原语

pub use params::*;
pub use source::{SoundEffectHandle, SoundEffectSource};
