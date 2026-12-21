use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use rquickjs::{AsyncContext, AsyncRuntime, Function};

use super::bridges::register_bridges;
use super::misc::{engine_error_message, now_ms};
use super::{EngineLog, HOST_SHIM_JS, PACKAGES_BUNDLE_JS};

const MEMORY_LIMIT: usize = 256 * 1024 * 1024;
// JS 层栈上限必须显著小于每插件执行线程的原生栈（PLUGIN_THREAD_STACK）。
// QuickJS 按「执行线程栈顶 - 上限」判定超限：若上限 ≥ 线程实际可用原生栈，
// 深递归插件（如 jsjiami 混淆 VM）会打穿 OS 守护页导致整个 App 原生崩溃。
// 注意：rquickjs 0.12 的 set_max_stack_size 会把 >16MiB 的值静默视为 0，
// 因此这里必须取 16MiB 且不可再调大。
const MAX_STACK_SIZE: usize = 16 * 1024 * 1024;
/// 每插件独占线程的原生栈大小（深递归 QuickJS 字节码 + 释放深度对象链）。
/// 线程栈按需提交物理页，64MB 是虚拟地址保留，不会常驻 RSS。
const PLUGIN_THREAD_STACK: usize = 64 * 1024 * 1024;
/// 销毁时等待插件线程在自身线程上释放 QuickJS 资源（ctx/runtime）的预算。
pub(super) const DROP_LIVE_TIMEOUT: Duration = Duration::from_secs(5);
/// 发出停止信号后等待插件线程退出并 join 的预算；超时则脱离线程，不阻塞宿主。
pub(super) const WORKER_STOP_TIMEOUT: Duration = Duration::from_secs(2);

fn worker_thread_name(plugin_id: &str) -> String {
    let clean: String = plugin_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(20)
        .collect();
    if clean.is_empty() {
        "plugin".to_string()
    } else {
        format!("plugin-{clean}")
    }
}

/// 插件独占执行线程：每个插件实例拥有独立的 OS 线程（64MB 栈）+ 独立的
/// current_thread tokio runtime。插件的 QuickJS 运行时/上下文、加载、调用、
/// background drive() 与销毁释放都在该线程上执行，单插件死循环/深递归不会
/// 影响其他插件或宿主线程（per-thread interrupt handler 独立生效）。
pub(crate) struct PluginWorker {
    handle: tokio::runtime::Handle,
    stop_tx: StdMutex<Option<tokio::sync::oneshot::Sender<()>>>,
    join: StdMutex<Option<std::thread::JoinHandle<()>>>,
    done_rx: StdMutex<Option<tokio::sync::oneshot::Receiver<()>>>,
    thread_id: std::thread::ThreadId,
    stopped: AtomicBool,
}

impl PluginWorker {
    pub(super) fn spawn(plugin_id: &str) -> Result<Arc<Self>, String> {
        let (handle_tx, handle_rx) = std::sync::mpsc::channel();
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
        let join = std::thread::Builder::new()
            .name(worker_thread_name(plugin_id))
            .stack_size(PLUGIN_THREAD_STACK)
            .spawn(move || {
                // 退出守卫：仅在线程内完成 runtime/tasks/QuickJS 资源释放后才通知
                // 等待方（提前返回/构建失败/panic 展开时也会随局部变量析构通知）。
                let done_guard = done_tx;
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                let info = (rt.handle().clone(), std::thread::current().id());
                if handle_tx.send(info).is_err() {
                    return;
                }
                rt.block_on(async move {
                    let _ = stop_rx.await;
                });
                drop(rt);
                drop(done_guard);
            })
            .map_err(|e| format!("启动插件线程失败: {e}"))?;
        let (handle, thread_id) = handle_rx
            .recv()
            .map_err(|_| "插件线程初始化失败".to_string())?;
        Ok(Arc::new(Self {
            handle,
            stop_tx: StdMutex::new(Some(stop_tx)),
            join: StdMutex::new(Some(join)),
            done_rx: StdMutex::new(Some(done_rx)),
            thread_id,
            stopped: AtomicBool::new(false),
        }))
    }

    /// 把一段驱动 future 调度到该插件线程执行并等待结果。
    pub(super) async fn run<F, T>(&self, fut: F) -> Result<T, String>
    where
        F: Future<Output = T> + Send + 'static,
        T: Send + 'static,
    {
        if self.stopped.load(Ordering::Acquire) {
            return Err("插件线程已停止".to_string());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.handle.spawn(async move {
            let out = fut.await;
            let _ = tx.send(out);
        });
        rx.await.map_err(|_| "插件 JS 任务已被丢弃".to_string())
    }

    pub(super) fn spawn_detached<F>(&self, fut: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        if !self.stopped.load(Ordering::Acquire) {
            self.handle.spawn(fut);
        }
    }

    fn is_current_thread(&self) -> bool {
        std::thread::current().id() == self.thread_id
    }

    pub(super) fn drop_on_worker_thread<T: Send + 'static>(&self, value: T) {
        if self.is_current_thread() || self.stopped.load(Ordering::Acquire) {
            drop(value);
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel();
        self.handle.spawn(async move {
            drop(value);
            let _ = tx.send(());
        });
        let _ = rx.recv_timeout(DROP_LIVE_TIMEOUT);
    }

    fn signal_stop(&self) {
        if self.stopped.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Some(tx) = self
            .stop_tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = tx.send(());
        }
    }

    pub(super) async fn stop_and_join(&self, wait: Duration) -> bool {
        self.signal_stop();
        if self.is_current_thread() {
            return false;
        }
        let done = self
            .done_rx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let Some(done) = done else {
            return false;
        };
        let exited = tokio::time::timeout(wait, async move {
            let _ = done.await;
        })
        .await
        .is_ok();
        if !exited {
            return false;
        }
        if let Some(join) = self.join.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = join.join();
        }
        true
    }
}

impl Drop for PluginWorker {
    fn drop(&mut self) {
        // 兜底：未走正常 unload 路径时也通知线程退出；不在此阻塞 join。
        self.signal_stop();
    }
}

/// 停止插件线程并在预算内 join；超时则脱离线程（不阻塞宿主）。
pub(super) async fn stop_worker(plugin_id: &str, worker: &Arc<PluginWorker>) {
    if !worker.stop_and_join(WORKER_STOP_TIMEOUT).await {
        eprintln!(
            "[plugin_host] 插件线程 {}s 内未退出（已脱离，稍后自行回收）：{}",
            WORKER_STOP_TIMEOUT.as_secs(),
            plugin_id
        );
    }
}

pub(super) async fn create_runtime() -> Result<(AsyncRuntime, AsyncContext, Arc<AtomicI64>), String>
{
    let runtime = AsyncRuntime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(MEMORY_LIMIT).await;
    runtime.set_max_stack_size(MAX_STACK_SIZE).await;
    let deadline = Arc::new(AtomicI64::new(0));
    let d = deadline.clone();
    runtime
        .set_interrupt_handler(Some(Box::new(move || {
            let until = d.load(Ordering::Relaxed);
            if until <= 0 {
                return false;
            }
            now_ms() >= until
        })))
        .await;
    let ctx = AsyncContext::full(&runtime)
        .await
        .map_err(|e| e.to_string())?;
    Ok((runtime, ctx, deadline))
}

pub(super) async fn setup_context(
    http: &Arc<super::HttpBridge>,
    store: &Arc<super::PluginStore>,
    emitter: &Option<super::PluginEventEmitter>,
    plugin_id: &str,
    ctx: &AsyncContext,
    logs: &Arc<StdMutex<Vec<EngineLog>>>,
    current_call: &Arc<AtomicU64>,
) -> Result<(), String> {
    let update_alert = emitter.as_ref().map(|e| (plugin_id.to_string(), e.clone()));
    ctx.async_with(async |ctx| {
        let inner: rquickjs::Result<()> = (|| {
            register_bridges(&ctx, http, store, logs, current_call, &update_alert)?;
            ctx.eval::<(), _>(HOST_SHIM_JS)?;
            ctx.eval::<(), _>(PACKAGES_BUNDLE_JS)?;
            let globals = ctx.globals();
            let post: Function = globals.get("__xyPostSetup")?;
            post.call::<_, ()>(())
        })();
        inner.map_err(|e| engine_error_message(&ctx, &e))
    })
    .await
}
