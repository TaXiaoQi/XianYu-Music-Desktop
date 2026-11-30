// macOS 插件编辑器窗口：AppKit NSWindow + 主线程 tick 状态机。
// AppKit 约束：所有 UI 操作必须在主线程（经 AppHandle::run_on_main_thread）；
// 插件编辑器视图（AU CocoaUI / LV2 CocoaUI / VST3 NSView）由 editor.open(WindowHandle::NSView)
// 挂载到窗口 contentView。与 Windows 版 editor_window.rs 行为面对齐：
// 8 秒打开超时、panic 捕获、关闭时收割参数、打开中重复调用 → 聚焦现有窗口。
//
// 线程模型：窗口在主线程创建后以 SendWindow 包装（仅搬运、不跨线程调用）；
// 心跳线程每 15ms 经 run_on_main_thread 派发一个 tick 闭包，在主线程上
// 消费跨线程指令（关闭/聚焦）、驱动打开状态机、on_idle、尺寸跟踪与收尾。
// 不使用自定义 ObjC 类（规避 NSTimer target 的 declare_class 复杂度）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask};
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize, NSString};

use truce_rack::core::editor::WindowHandle;

use super::rack::SharedRack;

const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);
const OPEN_DEADLINE: Duration = Duration::from_millis(500);
const TICK_INTERVAL: Duration = Duration::from_millis(15);
const FALLBACK_SIZE: (u32, u32) = (400, 300);

/// 主线程 UI 对象搬运包装：仅在主线程闭包内解引用调用，与 Windows 版 SendHwnd 同纪律。
struct SendWindow(Retained<NSWindow>);
unsafe impl Send for SendWindow {}

/// 心跳线程搬运包装：Arc<TickState> 仅经 run_on_main_thread 搬运到主线程闭包，
/// 所有解引用都在主线程 tick 内（与 SendWindow 同纪律），故可跨线程 Send/Sync。
/// 注意：必须整体捕获（经 Deref 使用），闭包精确捕获 `.0` 会穿透安全声明。
#[derive(Clone)]
struct SendTickState(Arc<TickState>);
unsafe impl Send for SendTickState {}
unsafe impl Sync for SendTickState {}
impl std::ops::Deref for SendTickState {
    type Target = TickState;
    fn deref(&self) -> &TickState {
        &self.0
    }
}

#[derive(Default)]
struct EditorFlags {
    close_requested: AtomicBool,
    focus_requested: AtomicBool,
}

impl EditorFlags {
    fn close(&self) {
        self.close_requested.store(true, Ordering::Release);
    }
    fn focus(&self) {
        self.focus_requested.store(true, Ordering::Release);
    }
}

struct EditorEntry {
    flags: Arc<EditorFlags>,
    done_rx: Receiver<()>,
}

static EDITORS: OnceLock<Mutex<std::collections::HashMap<String, EditorEntry>>> = OnceLock::new();

fn editors() -> &'static Mutex<std::collections::HashMap<String, EditorEntry>> {
    EDITORS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn editor_key(format: &str, unique_id: &str) -> String {
    format!("{format}::{unique_id}")
}

/// tick 状态机共享数据（心跳线程与主线程 tick 闭包共享）。
/// SendWindow 遵循 SendHwnd 纪律：仅搬运，所有调用都在主线程 tick 闭包内。
struct TickState {
    window: SendWindow,
    rack: Arc<SharedRack>,
    format: String,
    unique_id: String,
    flags: Arc<EditorFlags>,
    running: Arc<AtomicBool>,
    // None=Opening（Some 为打开截止时刻）；打开失败/窗口关闭即收尾
    open_deadline: Mutex<Instant>,
    opened: AtomicBool,
    last_size: Mutex<(u32, u32)>,
    done_tx: Mutex<Option<Sender<()>>>,
    on_closed: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

pub fn open_editor(
    app: tauri::AppHandle,
    rack: Arc<SharedRack>,
    format: &str,
    unique_id: &str,
    title: &str,
    on_closed: impl FnOnce() + Send + 'static,
) -> Result<(), String> {
    let key = editor_key(format, unique_id);
    {
        let mut map = editors().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get(&key) {
            entry.flags.focus();
            return Ok(());
        }
        let (_, placeholder_rx) = channel::<()>();
        map.insert(
            key.clone(),
            EditorEntry {
                flags: Arc::new(EditorFlags::default()),
                done_rx: placeholder_rx,
            },
        );
    }

    let (ready_tx, ready_rx) = channel::<Result<SendWindow, String>>();
    let (done_tx, done_rx) = channel::<()>();
    let flags = {
        let mut map = editors().lock().unwrap_or_else(|e| e.into_inner());
        map.get_mut(&key).map(|entry| {
            let flags = entry.flags.clone();
            entry.done_rx = done_rx;
            flags
        })
    }
    .ok_or_else(|| "编辑器注册表异常".to_string())?;

    // ---- 主线程建窗 ----
    let app_for_window = app.clone();
    let title_owned = title.to_string();
    let spawn_result = app_for_window.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = ready_tx.send(Err("非主线程，无法创建 AppKit 窗口".into()));
            return;
        };
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Miniaturizable
            | NSWindowStyleMask::Resizable;
        let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(640.0, 480.0));
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                mtm.alloc(),
                rect,
                style,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        window.setTitle(&NSString::from_str(&title_owned));
        window.center();
        // 关闭后保留 Retained 有效性（teardown 由状态机处理）
        unsafe { window.setReleasedWhenClosed(false) };
        let _ = ready_tx.send(Ok(SendWindow(window)));
    });
    if let Err(error) = spawn_result {
        remove_registry(&key);
        return Err(format!("编辑器主线程任务调度失败: {error}"));
    }

    let window = match ready_rx.recv_timeout(Duration::from_secs(8)) {
        Ok(Ok(window)) => window,
        Ok(Err(error)) => {
            remove_registry(&key);
            return Err(error);
        }
        Err(_) => {
            remove_registry(&key);
            return Err("编辑器打开超时（插件无响应或已崩溃）".into());
        }
    };

    // ---- 心跳线程：15ms 派发主线程 tick ----
    let state = Arc::new(TickState {
        window,
        rack: rack.clone(),
        format: format.to_string(),
        unique_id: unique_id.to_string(),
        flags,
        running: Arc::new(AtomicBool::new(true)),
        open_deadline: Mutex::new(Instant::now() + OPEN_DEADLINE),
        opened: AtomicBool::new(false),
        last_size: Mutex::new((0, 0)),
        done_tx: Mutex::new(Some(done_tx)),
        on_closed: Mutex::new(Some(Box::new(on_closed))),
    });
    let app_for_tick = app.clone();
    let state_for_tick = SendTickState(state.clone());
    let spawned = std::thread::Builder::new()
        .name(format!("plugin-editor-{key}"))
        .spawn(move || loop {
            if !state_for_tick.0.running.load(Ordering::Acquire) {
                break;
            }
            let state_for_dispatch = state_for_tick.clone();
            let dispatch_result = app_for_tick.run_on_main_thread(move || {
                run_tick(&state_for_dispatch);
            });
            if dispatch_result.is_err() {
                break;
            }
            std::thread::sleep(TICK_INTERVAL);
        });
    if let Err(e) = spawned {
        // 清理已创建的窗口
        let state_for_cleanup = SendTickState(state.clone());
        let _ = app.run_on_main_thread(move || {
            with_window(&state_for_cleanup, |window| unsafe { window.close() });
        });
        remove_registry(&key);
        return Err(format!("编辑器心跳线程启动失败: {e}"));
    }

    Ok(())
}

fn remove_registry(key: &str) {
    editors()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(key);
}

/// 主线程 tick：状态机一拍。
fn run_tick(state: &TickState) {
    if state.flags.focus_requested.swap(false, Ordering::AcqRel) {
        with_window(state, |window| unsafe {
            window.makeKeyAndOrderFront(None);
        });
    }
    if state.flags.close_requested.swap(false, Ordering::AcqRel) {
        with_window(state, |window| unsafe {
            window.close();
        });
        return;
    }

    let visible = with_window(state, |window| window.isVisible());
    if !visible {
        // 用户点关闭按钮或 close() 已生效：收尾
        finish(state);
        return;
    }

    if !state.opened.load(Ordering::Acquire) {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| try_open_editor(state))) {
            Ok(Ok(())) => {
                state.opened.store(true, Ordering::Release);
            }
            Ok(Err(message)) => {
                let deadline_passed =
                    Instant::now() > *state.open_deadline.lock().unwrap_or_else(|e| e.into_inner());
                if message != RACK_BUSY || deadline_passed {
                    editor_log(&format!(
                        "[{pid}@{fmt}] open Err: {message}",
                        pid = std::process::id(),
                        fmt = state.format
                    ));
                    with_window(state, |window| unsafe { window.close() });
                    finish(state);
                }
                // RACK_BUSY 未超时：等下一拍重试
            }
            Err(_) => {
                editor_log(&format!(
                    "[{pid}@{fmt}] open PANICKED",
                    pid = std::process::id(),
                    fmt = state.format
                ));
                with_window(state, |window| unsafe { window.close() });
                finish(state);
            }
        }
        return;
    }

    // Open 态：idle + 尺寸跟踪
    let idle_crashed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        state.rack.try_with_slot(&state.format, &state.unique_id, |slot| {
            if let Some(editor) = slot.instance.editor() {
                if editor.is_open() {
                    editor.on_idle();
                }
            }
        });
    }))
    .is_err();
    if idle_crashed {
        editor_log(&format!(
            "[{pid}@{fmt}] on_idle PANICKED",
            pid = std::process::id(),
            fmt = state.format
        ));
        with_window(state, |window| unsafe { window.close() });
        finish(state);
        return;
    }
    let size = with_window(state, |window| {
        let Some(view) = window.contentView() else {
            return (0u32, 0u32);
        };
        let bounds = unsafe { view.bounds() };
        (bounds.size.width.max(0.0) as u32, bounds.size.height.max(0.0) as u32)
    });
    let mut last = state.last_size.lock().unwrap_or_else(|e| e.into_inner());
    if *last != (0, 0) && size != (0, 0) && size != *last {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            state.rack.try_with_slot(&state.format, &state.unique_id, |slot| {
                if let Some(editor) = slot.instance.editor() {
                    if editor.is_resizable() && editor.is_open() {
                        let _ = editor.set_size(size.0, size.1);
                    }
                }
            });
        }));
    }
    if size != (0, 0) {
        *last = size;
    }
}

const RACK_BUSY: &str = "机架忙";

/// Opening 态一拍：尝试把插件编辑器视图挂到 contentView。
fn try_open_editor(state: &TickState) -> Result<(), String> {
    let scale = with_window(state, |window| window.backingScaleFactor());
    let content_ptr = with_window(state, |window| {
        let Some(view) = window.contentView() else {
            return std::ptr::null_mut::<std::ffi::c_void>();
        };
        Retained::as_ptr(&view).cast::<std::ffi::c_void>().cast_mut()
    });
    let open_result = state.rack.try_with_slot(&state.format, &state.unique_id, |slot| {
        let Some(editor) = slot.instance.editor() else {
            return Err("该插件未提供编辑器".to_string());
        };
        editor
            .open(WindowHandle::NSView(content_ptr), scale)
            .map_err(|e| format!("插件编辑器打开失败: {e}"))?;
        let reported = editor.size();
        let size = reported
            .filter(|&(w, h)| w >= 48 && h >= 48)
            .unwrap_or(FALLBACK_SIZE);
        Ok(size)
    });
    match open_result {
        Some(Ok(size)) => {
            with_window(state, |window| unsafe {
                window.setContentSize(NSSize::new(
                    (size.0.max(160)) as f64,
                    (size.1.max(100)) as f64,
                ));
            });
            *state.last_size.lock().unwrap_or_else(|e| e.into_inner()) = size;
            editor_log(&format!(
                "[{pid}@{fmt}] open ok size={s0}x{s1}",
                pid = std::process::id(),
                fmt = state.format,
                s0 = size.0,
                s1 = size.1
            ));
            Ok(())
        }
        Some(Err(message)) => Err(message),
        None => Err(RACK_BUSY.to_string()),
    }
}

/// 在主线程上下文访问窗口（tick 闭包均运行于主线程）。
fn with_window<R>(state: &TickState, f: impl FnOnce(&NSWindow) -> R) -> R {
    f(&state.window.0)
}

/// 收尾：关闭插件视图 + 收割参数 + 移除注册表 + 唤醒等待者 + 停止心跳。
fn finish(state: &TickState) {
    if !state.running.swap(false, Ordering::AcqRel) {
        return;
    }
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        state.rack.with_slot(&state.format, &state.unique_id, |slot| {
            if let Some(editor) = slot.instance.editor() {
                editor.close();
            }
        });
    }));
    let harvested: Vec<(usize, f64)> = state
        .rack
        .with_slot(&state.format, &state.unique_id, |slot| {
            (0..slot.instance.parameter_count())
                .filter_map(|index| {
                    slot.instance
                        .parameter_value(index)
                        .ok()
                        .map(|value| (index, value))
                })
                .collect()
        })
        .unwrap_or_default();
    for (index, value) in harvested {
        state
            .rack
            .update_slot_param(&state.format, &state.unique_id, index, value);
    }

    remove_registry(&editor_key(&state.format, &state.unique_id));
    if let Some(sender) = state.done_tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = sender.send(());
    }
    if let Some(on_closed) = state.on_closed.lock().unwrap_or_else(|e| e.into_inner()).take() {
        on_closed();
    }
}

fn editor_log(msg: &str) {
    use std::io::Write;
    let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(std::env::temp_dir().join("plugin_editor.log"))
    else {
        return;
    };
    let mut f = std::io::BufWriter::new(file);
    let _ = writeln!(f, "{} {msg}", std::process::id());
    let _ = f.flush();
}

pub fn open_editor_keys() -> Vec<(String, String)> {
    editors()
        .lock()
        .map(|m| {
            m.keys()
                .filter_map(|k| {
                    let mut parts = k.splitn(2, "::");
                    let format = parts.next()?.to_string();
                    let unique_id = parts.next()?.to_string();
                    Some((format, unique_id))
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn close_editor(format: &str, unique_id: &str) {
    let key = editor_key(format, unique_id);
    let flags = editors()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .map(|entry| entry.flags.clone());
    if let Some(flags) = flags {
        flags.close();
    }
}

pub fn close_editor_blocking(format: &str, unique_id: &str) {
    let key = editor_key(format, unique_id);
    let entry = {
        let mut map = editors().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&key)
    };
    let Some(entry) = entry else {
        return;
    };
    entry.flags.close();
    let _ = entry.done_rx.recv_timeout(CLOSE_TIMEOUT);
}
