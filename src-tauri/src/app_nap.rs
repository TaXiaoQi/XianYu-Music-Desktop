//! mac App Nap 抑制：播放中挂 `NSProcessInfo` activity，防止系统把后台化的
//! 本应用挂起（音频断流/解码停摆）。允许系统空闲休眠（省电），只豁免本进程。
//!
//! 实现自持活动令牌：beginActivity 返回的 token 必须在 endActivity 时原样
//! 归还，不能丢失；播放状态由 update_native_tray_menu 播放状态推送驱动
//! （播放中每 500ms 推一次快照），内部按「已持/未持」幂等去重，重复调用无副作用。
//!
//! 常量来源：macOS SDK 头文件 NSProcessInfo.h（NSActivityOptions）：
//! - NSActivityIdleSystemSleepDisabled            = 1 << 20（阻止*系统*空闲休眠）
//! - NSActivityBackground                         = 1 << 25（标记后台活动，豁免 App Nap）
//! - NSActivityUserInitiated                      = 0x00FFFFFF | IdleSystemSleepDisabled
//! - NSActivityUserInitiatedAllowingIdleSystemSleep
//!     = UserInitiated & ~IdleSystemSleepDisabled = 0x00EFFFFF
//!   即允许系统休眠、本进程不被 App Nap 挂起（含 Background 位豁免）。
//!   注意不可写成 (1 << 25) | (1 << 20)：1 << 20 恰是「阻止系统休眠」位，
//!   与本特性「允许系统休眠」的目标相悖。
//!
//! objc2 绑定为类型化 API（NSProcessInfo::beginActivityWithOptions_reason /
//! endActivity），token 存 ProtocolObject<dyn NSObjectProtocol>（即 ObjC 侧
//! 的 NSObject* 活动令牌），进程级全局单份。仅 macOS 编译；其余平台为空 stub。

#[cfg(target_os = "macos")]
mod imp {
    use std::sync::{Mutex, OnceLock};

    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    /// NSActivityUserInitiatedAllowingIdleSystemSleep 的展开值
    /// （来源见模块级注释；0x00FFFFFF & !0x00100000 = 0x00EFFFFF）
    const NS_ACTIVITY_USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP: u64 = 0x00EF_FFFF;
    /// 活动原因：Xcode 调试器 / 能耗报告中可见，便于排查
    const ACTIVITY_REASON: &str = "弦予音乐播放中";

    /// 当前持有的 activity token（Some = 播放中已抑制 App Nap）。
    /// 全局单份：beginActivity/endActivity 严格配对，None 即未持活动。
    static ACTIVITY_TOKEN: OnceLock<
        Mutex<Option<ActivityToken>>,
    > = OnceLock::new();

    /// 活动令牌包装：beginActivityWithOptions:reason: 返回的是不透明的
    /// NSObject 实例（objc2 绑定为 ProtocolObject<dyn NSObjectProtocol>），
    /// 该 trait 对象本身未承诺 Send，导致 Retained 包裹后无法进静态存储。
    /// NSProcessInfo 按文档线程安全，令牌亦为无线程亲和性的普通对象，
    /// 跨线程仅用于 endActivity 原样归还，故手动承诺 Send（不接触内部数据）。
    struct ActivityToken(Retained<ProtocolObject<dyn NSObjectProtocol>>);
    // SAFETY: 见上；令牌不携带线程亲和状态，endActivity 可在任意线程调用
    unsafe impl Send for ActivityToken {}

    fn token_slot() -> &'static Mutex<Option<ActivityToken>> {
        ACTIVITY_TOKEN.get_or_init(|| Mutex::new(None))
    }

    /// 播放状态变化：playing=true 且未持活动 → beginActivity；playing=false
    /// 且持有 → endActivity 归还令牌并清空。幂等，可被 500ms 状态快照反复调用。
    pub fn set_active(playing: bool) {
        let Ok(mut guard) = token_slot().lock() else {
            return;
        };
        if playing {
            if guard.is_some() {
                return;
            }
            let info = NSProcessInfo::processInfo();
            let reason = NSString::from_str(ACTIVITY_REASON);
            let token = info.beginActivityWithOptions_reason(
                NSActivityOptions(NS_ACTIVITY_USER_INITIATED_ALLOWING_IDLE_SYSTEM_SLEEP),
                &reason,
            );
            *guard = Some(ActivityToken(token));
        } else if let Some(token) = guard.take() {
            // SAFETY: token 由 beginActivity 返回，是合法的活动令牌
            let info = NSProcessInfo::processInfo();
            unsafe { info.endActivity(&token.0) };
        }
    }
}

/// 播放状态变化：抑制/解除 App Nap（macOS 实现）。
/// app 参数仅为与跨平台调用点签名对齐保留；活动是进程级资源，无需句柄。
#[cfg(target_os = "macos")]
pub fn set_active(_app: &tauri::AppHandle, playing: bool) {
    imp::set_active(playing);
}

/// 非 mac 平台占位：App Nap 是 macOS 独有机制（Windows/Linux 由系统调度策略处理）
#[cfg(not(target_os = "macos"))]
pub fn set_active<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, _playing: bool) {}
