//! mac Handoff 接续接收：iPhone 端「弦予音乐」发布 NSUserActivity
//! （activityType `cc.xymusic.mobile.playback`，userInfo 含 path/title/artist，
//! 见移动端 ios/Runner/IosSpotlightPlugin.swift），用户在 Dock 点击
//! 「在 Mac 上继续」后，AppKit 派发
//! NSApplicationDidContinueUserActivityNotification——本模块观察该通知，
//! 提取歌曲元数据后 emit `handoff:playback` 给前端，前端在其自身曲库中
//! 按 title/artist 匹配并播放（两端曲库相互独立，iOS 本地 path 对 Mac
//! 无意义）。
//!
//! 接入约束：
//! - 接收方 Info.plist 必须声明 NSUserActivityTypes（见 macos-info.plist），
//!   系统才会为本 App 展示接续入口；
//! - 端到端生效还需：iPhone 与 Mac 登录同一 iCloud、蓝牙与 Wi-Fi 均开启、
//!   两端 App 以同一开发者 Team 签名；
//! - 通知 userInfo 中 NSUserActivity 的键名文档未固化，兼容
//!   "NSUserActivity" / "activity" 两种取法。
//!
//! 实现范式与 dock_menu.rs 相同：define_class 常驻对象 + APP_HANDLE
//! OnceLock + AppKit 注册收拢主线程（通知本身也在主线程派发，回调里的
//! emit 走 tauri 线程安全通路）。仅 macOS 编译；其余平台为空 stub。

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::OnceLock;

    use objc2::define_class;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject};
    use objc2::{ClassType, MainThreadOnly};
    use objc2_foundation::{NSNotificationCenter, NSString};
    use tauri::{AppHandle, Emitter};

    /// 前端监听的事件名（playerLifecycle.ts init 注册）
    const EVENT_NAME: &str = "handoff:playback";
    /// iOS 端 activityType 前缀：只认自家 activity，忽略其它来源
    const ACTIVITY_PREFIX: &str = "cc.xymusic.";
    /// Spotlight 点击回流的 activityType（CSSearchableItemActionType，
    /// spotlight.rs 写入的条目被点击时系统以该 activityType 回流本应用）
    const SPOTLIGHT_ACTIVITY_PREFIX: &str = "com.apple.coreservices.searchable-item";
    /// Spotlight 回流时 activity.userInfo 中的条目唯一标识键
    /// （CSSearchableItemActivityIdentifier，spotlight.rs 以歌曲 path 作该值）
    const SPOTLIGHT_ID_KEY: &str = "kCSSearchableItemActivityIdentifier";

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    define_class!(
        // SAFETY:
        // - NSObject 无子类化约束。
        // - 不实现 Drop（NSNotificationCenter 对 selector 式 observer 强引用，
        //   常驻至进程退出，无需手动移除）。
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct HandoffObserver;

        impl HandoffObserver {
            // NSNotificationCenter 回调：notification 携带 NSUserActivity
            #[unsafe(method(handoffNotification:))]
            unsafe fn handoff_notification(&self, notification: *mut AnyObject) {
                unsafe { handle_notification(notification) };
            }
        }
    );

    /// NSDictionary objectForKey: 裸指针取值（+0 autoreleased，主线程
    /// autorelease pool 兜底），再按 NSString 读出
    unsafe fn dict_get_string(dict: *mut AnyObject, key: &str) -> Option<String> {
        let ns_key = NSString::from_str(key);
        let value: *mut AnyObject = msg_send![dict, objectForKey: &*ns_key];
        let s = value.cast::<NSString>().as_ref()?;
        Some(s.to_string())
    }

    unsafe fn handle_notification(notification: *mut AnyObject) {
        // note.userInfo → NSUserActivity（键名兼容 "NSUserActivity"/"activity"）
        let note = notification.cast::<NSObject>().as_ref();
        let Some(note) = note else { return };
        let user_info: *mut AnyObject = msg_send![note, userInfo];
        if user_info.is_null() {
            return;
        }
        let mut activity: *mut AnyObject = std::ptr::null_mut();
        for key in ["NSUserActivity", "activity"] {
            let ns_key = NSString::from_str(key);
            let found: *mut AnyObject = msg_send![user_info, objectForKey: &*ns_key];
            if !found.is_null() {
                activity = found;
                break;
            }
        }
        if activity.is_null() {
            return;
        }

        let activity_type: *mut AnyObject = msg_send![activity, activityType];
        let Some(activity_type) = activity_type.cast::<NSString>().as_ref() else {
            return;
        };
        let activity_type_str = activity_type.to_string();

        // Spotlight 点击回流分支：activityType 以 searchable-item 开头
        // （CSSearchableItemActionType）。spotlight.rs 以歌曲本地 path 作条目
        // 唯一标识，回流时 activity.userInfo 直接携带
        // kCSSearchableItemActivityIdentifier=path → 走前端 path 精确命中播放
        if activity_type_str.starts_with(SPOTLIGHT_ACTIVITY_PREFIX) {
            let activity_info: *mut AnyObject = msg_send![activity, userInfo];
            if activity_info.is_null() {
                return;
            }
            let path = dict_get_string(activity_info, SPOTLIGHT_ID_KEY);
            if path.is_none() {
                return;
            }
            let Some(app) = APP_HANDLE.get() else { return };
            let _ = app.emit(
                EVENT_NAME,
                serde_json::json!({ "title": null, "artist": null, "path": path }),
            );
            return;
        }

        // Handoff 接续分支（与 Spotlight 分支互斥）：iOS 端自有 activityType
        if !activity_type_str.starts_with(ACTIVITY_PREFIX) {
            return;
        }

        let activity_info: *mut AnyObject = msg_send![activity, userInfo];
        if activity_info.is_null() {
            return;
        }
        let title = dict_get_string(activity_info, "title");
        let artist = dict_get_string(activity_info, "artist");
        let path = dict_get_string(activity_info, "path");
        if title.is_none() && path.is_none() {
            return;
        }
        let Some(app) = APP_HANDLE.get() else { return };
        let _ = app.emit(
            EVENT_NAME,
            serde_json::json!({ "title": title, "artist": artist, "path": path }),
        );
    }

    fn init_main_thread() {
        // SAFETY: observer 常驻泄漏一次（无 ivar，走 NSObject init）。
        let observer: Retained<HandoffObserver> =
            unsafe { msg_send![HandoffObserver::class(), new] };
        let center = NSNotificationCenter::defaultCenter();
        unsafe {
            center.addObserver_selector_name_object(
                &observer,
                objc2::sel!(handoffNotification:),
                Some(&NSString::from_str(
                    "NSApplicationDidContinueUserActivityNotification",
                )),
                None,
            );
        }
        std::mem::forget(observer);
    }

    pub fn init(app: &AppHandle) {
        if APP_HANDLE.set(app.clone()).is_err() {
            return;
        }
        let handle = app.clone();
        let _ = handle.clone().run_on_main_thread(move || {
            init_main_thread();
        });
    }
}

/// 启动期初始化：setup 阶段调用（app_runtime::setup_app）
#[cfg(target_os = "macos")]
pub fn init(app: &tauri::AppHandle) {
    imp::init(app);
}

/// 非 mac 平台占位：Handoff 接续仅 macOS 有接收端实现
#[cfg(not(target_os = "macos"))]
pub fn init<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}
