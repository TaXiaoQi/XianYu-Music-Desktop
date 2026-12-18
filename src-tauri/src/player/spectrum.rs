// 频谱可视化 shim：build_frequency_bands（汉宁窗 + FFT + 平方律频段聚合）
// 与 RealtimeSpectrumAnalyzer（流式分析器）统一在共享 core
// （xianyu_core::player::spectrum，含全局 FFT 计划与复数缓冲复用优化），
// 端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::player::spectrum::*;
