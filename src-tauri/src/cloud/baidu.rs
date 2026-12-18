// 百度网盘 provider shim：OAuth 轨（xpan API）/ Cookie 轨（网页 API）双轨
// 凭据、分享 verify→list→转存、直链 sign 铸造等完整实现统一在共享 core
// （xianyu_core::cloud::baidu），端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::cloud::baidu::*;
