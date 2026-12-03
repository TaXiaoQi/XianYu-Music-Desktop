//! mac Dock 集成：Dock 图标右键菜单（播放/暂停、上一首、下一首）与播放中角标。
//!
//! 菜单事件复用托盘/应用菜单同一条通路（app_runtime::handle_app_menu_event →
//! emit_tray_action → 前端 handleTrayMenuAction），零新增前端逻辑；角标由
//! update_native_tray_menu 状态推送驱动（仅播放状态变化时重建/更新）。
//!
//! dockMenu 的 setter 未被 objc2-app-kit 生成（协议方式只在 NSDockTilePlugin
//! 出现），经 respondsToSelector 探测后 msg_send 调用 NSApplication 的
//! setDockMenu:（macOS 10.6+ 实际存在的属性写入方法）；系统不可用时静默
//! 跳过，菜单缺失不影响其它通路。所有 AppKit 调用经 run_on_main_thread
//! 收拢到主线程。仅 macOS 编译；其余平台为空 stub。

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::{Mutex, OnceLock};

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject};
    use objc2::{define_class, msg_send, ClassType, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSApplication, NSDockTile, NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    use tauri::AppHandle;

    use crate::app_menu::system_menu_language;
    use crate::app_runtime::{
        current_native_tray_menu_state, handle_app_menu_event, TRAY_MENU_NEXT_ID,
        TRAY_MENU_PLAY_ID, TRAY_MENU_PREV_ID,
    };

    // 菜单项 tag → 托盘 action id 映射（NSMenuItem.tag 为 NSInteger/isize）
    const TAG_TOGGLE: isize = 0;
    const TAG_PREV: isize = 1;
    const TAG_NEXT: isize = 2;

    // Dock 菜单 handler：AppKit 对 menu item target 是弱引用，必须由我们持有。
    // 对象 MainThreadOnly，跨线程仅以 usize 存裸指针（只在主线程解引用）。
    static HANDLER: OnceLock<usize> = OnceLock::new();
    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
    static LANGUAGE: Mutex<Option<String>> = Mutex::new(None);
    static LAST_PLAYING: Mutex<bool> = Mutex::new(false);

    define_class!(
        // SAFETY:
        // - NSObject 无子类化约束。
        // - 不实现 Drop（进程退出前不释放，随 NSApp 生命周期常驻）。
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct DockMenuHandler;

        impl DockMenuHandler {
            // NSMenuItem action：sender 是被点击的项，tag 区分动作
            #[unsafe(method(dockItemAction:))]
            unsafe fn dock_item_action(&self, sender: *mut AnyObject) {
                let Some(item) = sender.cast::<NSMenuItem>().as_ref() else {
                    return;
                };
                let action = match item.tag() {
                    TAG_TOGGLE => TRAY_MENU_PLAY_ID,
                    TAG_PREV => TRAY_MENU_PREV_ID,
                    TAG_NEXT => TRAY_MENU_NEXT_ID,
                    _ => return,
                };
                if let Some(app) = APP_HANDLE.get() {
                    handle_app_menu_event(app, action);
                }
            }
        }
    );

    fn labels(language: &str, playing: bool) -> (String, String, String) {
        match language {
            "en-US" => (
                if playing { "Pause" } else { "Play" }.to_string(),
                "Previous".to_string(),
                "Next".to_string(),
            ),
            "zh-TW" => (
                if playing { "暫停" } else { "播放" }.to_string(),
                "上一首".to_string(),
                "下一首".to_string(),
            ),
            _ => (
                if playing { "暂停" } else { "播放" }.to_string(),
                "上一首".to_string(),
                "下一首".to_string(),
            ),
        }
    }

    /// 构建菜单并挂到 NSApp.dockMenu；同时按 playing 更新角标（主线程）
    fn rebuild(mtm: MainThreadMarker, playing: bool) {
        // 注意 get() 返回 &usize：必须先取值再转对象指针（此前误把槽位地址
        // 当对象指针传给 setTarget:，AppKit 弱引用 storeWeak 直接崩溃）
        let Some(addr) = HANDLER.get() else {
            return;
        };
        let raw = *addr as *mut DockMenuHandler;
        let handler = unsafe { &*raw };

        let language = LANGUAGE
            .lock()
            .ok()
            .and_then(|cached| cached.clone())
            .unwrap_or_else(system_menu_language);
        let (play_label, prev_label, next_label) = labels(&language, playing);

        let menu = NSMenu::initWithTitle(mtm.alloc(), &NSString::from_str("dock"));
        let entries = [
            (TAG_TOGGLE, play_label),
            (TAG_PREV, prev_label),
            (TAG_NEXT, next_label),
        ];
        for (tag, title) in entries {
            let item = unsafe {
                NSMenuItem::initWithTitle_action_keyEquivalent(
                    mtm.alloc(),
                    &NSString::from_str(&title),
                    Some(objc2::sel!(dockItemAction:)),
                    &NSString::from_str(""),
                )
            };
            unsafe { item.setTarget(Some(handler)) };
            item.setTag(tag);
            menu.addItem(&item);
        }

        let app = NSApplication::sharedApplication(mtm);
        unsafe {
            let set_dock_menu = objc2::sel!(setDockMenu:);
            let responds: bool = msg_send![&*app, respondsToSelector: set_dock_menu];
            if responds {
                let _: () = msg_send![&*app, setDockMenu: &*menu];
            }
        }
        update_badge(&app, playing);
    }

    fn update_badge(app: &NSApplication, playing: bool) {
        let tile: Retained<NSDockTile> = app.dockTile();
        if playing {
            tile.setBadgeLabel(Some(&NSString::from_str("▶")));
        } else {
            tile.setBadgeLabel(None);
        }
    }

    fn state_playing(app: &AppHandle) -> bool {
        current_native_tray_menu_state(app).is_playing
    }

    fn init_main_thread(handle: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // AppKit 对 menu item target 是弱引用：泄漏一次常驻持有（无 ivar，
        // 走 NSObject init；指针仅存 usize，MainThreadOnly 只在主线程解引用）
        let handler: Retained<DockMenuHandler> = unsafe { msg_send![DockMenuHandler::class(), new] };
        let raw = Retained::into_raw(handler);
        if HANDLER.set((raw as *const DockMenuHandler) as usize).is_err() {
            drop(unsafe { Retained::from_raw(raw) });
            return;
        }
        if let Ok(mut cached) = LANGUAGE.lock() {
            *cached = Some(system_menu_language());
        }
        rebuild(mtm, state_playing(handle));
    }

    pub fn init(app: &AppHandle) {
        if APP_HANDLE.set(app.clone()).is_err() {
            return;
        }
        let handle = app.clone();
        let _ = handle.clone().run_on_main_thread(move || {
            init_main_thread(&handle);
        });
    }

    pub fn apply_language(app: &AppHandle, language: &str) {
        if let Ok(mut cached) = LANGUAGE.lock() {
            *cached = Some(language.to_string());
        }
        let handle = app.clone();
        let _ = handle.clone().run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            rebuild(mtm, state_playing(&handle));
        });
    }

    /// 播放状态变化：重建菜单（切换播放/暂停文案）并更新角标。
    /// update_native_tray_menu 播放中每 500ms 推送一次快照，按值变化去抖。
    pub fn update_play_state(app: &AppHandle, playing: bool) {
        {
            let mut last = match LAST_PLAYING.lock() {
                Ok(value) => value,
                Err(_) => return,
            };
            if *last == playing {
                return;
            }
            *last = playing;
        }
        let handle = app.clone();
        let _ = handle.clone().run_on_main_thread(move || {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            rebuild(mtm, playing);
        });
    }
}

/// 启动期初始化：setup 阶段调用
#[cfg(target_os = "macos")]
pub fn init(app: &tauri::AppHandle) {
    imp::init(app);
}

/// 应用内语言变化：同步 Dock 菜单文案
#[cfg(target_os = "macos")]
pub fn apply_language(app: &tauri::AppHandle, language: &str) {
    imp::apply_language(app, language);
}

/// 播放状态变化：Dock 菜单播放/暂停文案与角标跟随
#[cfg(target_os = "macos")]
pub fn update_play_state(app: &tauri::AppHandle, playing: bool) {
    imp::update_play_state(app, playing);
}

/// 非 mac 平台占位：Dock 是 macOS 独有概念
#[cfg(not(target_os = "macos"))]
pub fn init<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

#[cfg(not(target_os = "macos"))]
pub fn apply_language<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, _language: &str) {}

#[cfg(not(target_os = "macos"))]
pub fn update_play_state<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, _playing: bool) {}
