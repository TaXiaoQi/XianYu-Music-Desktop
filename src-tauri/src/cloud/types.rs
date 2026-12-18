// cloud_proxy 请求/响应契约 shim：CloudReq / CloudOut / OPS 白名单等统一在
// 共享 core（xianyu_core::cloud::types）。serde 字段名（provider/op/cred/params
// 及 CloudOut 的驼峰键）是前端冻结契约，Core 与移动端 cloud_types.dart 对齐，
// 端侧仅 re-export，不做任何改名转换。
pub use xianyu_core::cloud::types::*;
