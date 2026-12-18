// 网盘出站 HTTP shim：共享 Client 复用、Outbound（header/set_cookie 解析）、
// request / request_with_client / get / post_json / post_form、cookie_header、
// join_query、url_encode/url_decode 统一在共享 core（xianyu_core::cloud::http）。
// 端侧仅 re-export，公开签名逐字保持。
pub use xianyu_core::cloud::http::*;
