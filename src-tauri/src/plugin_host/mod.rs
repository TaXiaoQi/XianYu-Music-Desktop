pub mod commands;
mod http;
mod store;

mod bridges;
mod dispatch;
mod loader;
mod misc;
mod runtime;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod thread_tests;

use rquickjs::{AsyncContext, AsyncRuntime};
use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, AtomicU64};
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::Mutex as AsyncMutex;

pub use http::HttpBridge;
pub(crate) use runtime::PluginWorker;
use runtime::{stop_worker, DROP_LIVE_TIMEOUT};
pub use store::PluginStore;

pub const HOST_SHIM_JS: &str = include_str!("host_shim.js");
pub const PACKAGES_BUNDLE_JS: &str = include_str!("packages_bundle.js");

/// 调用/加载结束后的空闲中断窗口：超过后 interrupt handler 掐断仍在执行的 JS，
/// 防止单个插件的后台死循环长期占满自己的执行线程。
const IDLE_DEADLINE_MS: i64 = 60_000;

/// 插件线程持有的 QuickJS 运行时与上下文（所有访问都经 PluginWorker 路由到
/// 所属线程执行；二者在 destroy 时被送回该线程 drop）。
pub(crate) struct LiveRuntime {
    // 字段顺序不可调换：parallel 模式下 ctx 析构会把指针送入 runtime 的 drop
    // 通道，必须先释放 ctx 再由 runtime Drop 统一释放。
    pub(crate) ctx: AsyncContext,
    #[allow(dead_code)]
    pub(crate) runtime: AsyncRuntime,
}

/// 实例生命周期状态：`live` 与 `destroyed`/deadline 更新共用同一把锁，
/// 避免卸载与调用并发时调用方把已置过期的 deadline 又改回新的超时窗口。
pub(crate) struct InstanceState {
    pub(crate) live: Option<LiveRuntime>,
    pub(crate) destroyed: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PluginKind {
    MusicFree,
    Lx,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineLog {
    pub level: String,
    pub message: String,
    pub call_id: u64,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineLoadResult {
    pub ok: bool,
    pub error: Option<String>,
    pub metadata: Option<serde_json::Value>,
    pub logs: Vec<EngineLog>,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineCallResult {
    pub ok: bool,
    pub error: Option<String>,
    pub data: Option<serde_json::Value>,
    pub logs: Vec<EngineLog>,
}

pub struct PluginInstance {
    #[allow(dead_code)]
    pub id: String,
    pub kind: PluginKind,
    #[allow(dead_code)]
    pub metadata: serde_json::Value,
    pub(crate) state: StdMutex<InstanceState>,
    pub(crate) worker: Arc<PluginWorker>,
    pub(crate) deadline_ms: Arc<AtomicI64>,
    pub(crate) call_seq: Arc<AtomicU64>,
    pub(crate) current_call: Arc<AtomicU64>,
    pub(crate) logs: Arc<StdMutex<Vec<EngineLog>>>,
    pub(crate) call_lock: AsyncMutex<()>,
}

impl Drop for PluginInstance {
    fn drop(&mut self) {
        let live = self
            .state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .live
            .take();
        if let Some(live) = live {
            self.worker.drop_on_worker_thread(live);
        }
    }
}

/// 插件运行时事件出口（供 LX 插件 updateAlert 自报更新）。
/// 生产环境为 AppHandle::emit 实现，测试可注入捕获闭包。
pub type PluginEventEmitter = Arc<dyn Fn(&'static str, serde_json::Value) + Send + Sync>;

/// 前端监听 LX 插件更新事件名。
pub const PLUGIN_LX_UPDATE_ALERT_EVENT: &str = "plugin-lx-update-alert";

pub struct PluginEngine {
    http: Arc<HttpBridge>,
    store: Arc<PluginStore>,
    instances: AsyncMutex<HashMap<String, Arc<PluginInstance>>>,
    emitter: Option<PluginEventEmitter>,
}

impl PluginEngine {
    pub fn with_emitter(
        store_path: Option<std::path::PathBuf>,
        emitter: Option<PluginEventEmitter>,
    ) -> Self {
        let store = Arc::new(PluginStore::load(store_path));
        let http = Arc::new(HttpBridge::new(store.clone()));
        Self {
            http,
            store,
            instances: AsyncMutex::new(HashMap::new()),
            emitter,
        }
    }

    pub fn store(&self) -> &Arc<PluginStore> {
        &self.store
    }

    /// 供网络代理开关变化后清空 HTTP client 缓存（见 `netproxy::save`）。
    pub fn clear_http_clients(&self) {
        self.http.clear_clients();
    }

    /// 停止并释放一个已移除的插件实例：
    /// 1. 状态锁内置 destroyed + 过期 deadline 掐断在跑 JS（并阻止迟到调用写 deadline）；
    /// 2. 把 LiveRuntime 送回该插件自己的线程 drop（ctx 先于 runtime）；
    /// 3. 停止该插件线程的 runtime 并等待线程退出/join（超时则脱离，不阻塞宿主）。
    pub(crate) async fn shutdown_instance(&self, inst: &Arc<PluginInstance>) {
        let live = {
            let mut state = inst.state.lock().unwrap_or_else(|e| e.into_inner());
            state.destroyed = true;
            inst.deadline_ms
                .store(1, std::sync::atomic::Ordering::Relaxed);
            state.live.take()
        };
        if let Some(live) = live {
            let worker = inst.worker.clone();
            let drop_ok = tokio::time::timeout(
                DROP_LIVE_TIMEOUT,
                worker.run(async move {
                    drop(live);
                }),
            )
            .await;
            if drop_ok.is_err() {
                eprintln!(
                    "[plugin_host] 插件线程 {}s 内未完成首轮清理，继续停止线程：{}",
                    DROP_LIVE_TIMEOUT.as_secs(),
                    inst.id
                );
            }
        }
        stop_worker(&inst.id, &inst.worker).await;
    }

    async fn destroy(&self, plugin_id: &str) {
        if let Some(inst) = self.instances.lock().await.remove(plugin_id) {
            self.shutdown_instance(&inst).await;
        }
    }

    /// 只销毁与 `inst` 相同的实例：调用超时收尾时若插件已被重载成新实例，
    /// 不能误删同 id 的新实例。
    pub(crate) async fn destroy_matching(&self, plugin_id: &str, inst: &Arc<PluginInstance>) {
        let removed = {
            let mut instances = self.instances.lock().await;
            if instances
                .get(plugin_id)
                .is_some_and(|current| Arc::ptr_eq(current, inst))
            {
                instances.remove(plugin_id)
            } else {
                None
            }
        };
        if let Some(removed) = removed {
            self.shutdown_instance(&removed).await;
        }
    }

    pub async fn unload(&self, plugin_id: &str) {
        self.destroy(plugin_id).await;
    }
}
