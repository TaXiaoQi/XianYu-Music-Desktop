// PikPak 网盘 shim：登录/凭据轮换、list_dir、search_files、parse_share、
// direct_link 全部统一在共享 core（xianyu_core::cloud::pikpak），端侧仅
// re-export，公开入口路径保持不变。
pub use xianyu_core::cloud::pikpak::*;
