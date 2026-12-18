// 音效参数契约 shim：SoundEffectSettings / ReverbKind / SpatialMode /
// VirtualSurroundMode 及 28 个效果子参数类型（ModulationParams / FlangerParams /
// CompressorParams 等）逐字段核对与 Core 完全一致（唯一差异为 Core 多出
// treble 高音参数，属移动端超集），serde camelCase 字段名是前端冻结契约。
// 类型定义统一在共享 core（xianyu_core::player::sound_effect::mod），端侧
// params:: 路径仅 re-export 保持不变。
pub use xianyu_core::player::sound_effect::*;
