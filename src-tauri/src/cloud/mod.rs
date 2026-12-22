// 网盘业务实现统一在共享 core（xianyu_core::cloud）。
// 桌面端只保留该模块入口，公开路径 crate::cloud::* 保持不变。
pub use xianyu_core::cloud::*;
