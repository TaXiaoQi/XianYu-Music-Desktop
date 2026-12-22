//! 桌面端插件宿主薄适配：QuickJS 运行时统一在 `xianyu_core::plugin_host`
//! （`xy-plugin-host` crate），本模块只保留 Tauri 命令与系统代理注入。

pub mod commands;
