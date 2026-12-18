// 分享链接归属识别 shim：完整实现统一在共享 core（xianyu_core::cloud::parser），
// 含 11 盘分享域名正则的 LazyLock 静态缓存（自本端收敛进 Core）、parse_share_url
// 契约别名、is_lanzou_url / is_yun139_share_url 直链域名族判定与全量测试。
// 端侧仅 re-export，公开入口路径保持不变。
pub use xianyu_core::cloud::parser::*;
