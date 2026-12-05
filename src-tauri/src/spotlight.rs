//! mac Spotlight 索引：把正在播放的歌曲写入系统 Spotlight（CoreSpotlight），
//! 用户在 Spotlight 搜索到「弦予音乐」条目并点击后，系统以
//! NSUserActivity（activityType = CSSearchableItemActionType，即
//! `com.apple.coreservices.searchable-item`）回流本应用——该活动由
//! handoff.rs 的通知观察分支接收，取出条目唯一标识（即歌曲本地 path）
//! 后走 `handoff:playback` 事件的 path 精确命中分支直接播放。
//!
//! 条目设计：
//! - uniqueIdentifier = 歌曲本地 path（回流时原样带回，即播放钥匙）；
//! - domainIdentifier = `cc.xymusic.desktop.songs`（便于按域批量删除）；
//! - attributeSet 仅填 title/artist/duration/contentDescription，
//!   不设 contentURL / supportedSearchScopes——回流不靠 URL，靠活动标识。
//!
//! 索引走 `CSSearchableIndex`（Apple 文档标注线程安全，无需主线程收拢）；
//! completion 回调允许 nil（Apple API 可选参），无需 block2 运行时构造块。
//! 前端同 path 重复索引已去重（playerLifecycle.ts），Rust 侧不再缓存。
//! 仅 macOS 编译；其余平台为空 stub command，前端调用安全无感。

use xianyu_core::error::CommandError;

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2::AnyThread;
    use objc2_core_spotlight::{
        CSSearchableIndex, CSSearchableItem, CSSearchableItemAttributeSet,
    };
    use objc2_foundation::{NSArray, NSNumber, NSString};

    /// 条目域标识：把本应用的索引条目与其它 App 隔离，便于按域删除
    const DOMAIN_IDENTIFIER: &str = "cc.xymusic.desktop.songs";
    /// 条目内容类型（系统公共音频 UTI），Spotlight 侧展示归类用
    const ITEM_CONTENT_TYPE: &str = "public.audio";
    /// contentDescription 固定文案：Spotlight 结果里标明来源应用
    const CONTENT_DESCRIPTION: &str = "弦予音乐";

    /// 写入一首歌的 Spotlight 条目（每次调用全量替换语义由前端保证：同一
    /// 时刻只有一首在播，旧条目会被下一次 index 时的系统合并覆盖；
    /// 队列清空/退出时由前端调 clear 全量删除）
    pub fn index_song(path: &str, title: &str, artist: &str, duration: f64) -> Result<(), String> {
        // attributeSet：Spotlight 结果卡片展示的元数据（title/artist/duration）
        let attribute_set: Retained<CSSearchableItemAttributeSet> = unsafe {
            // initWithContentType 新签名依赖 uniform-type-identifiers 绑定
            // （UTType），为免再拖一个 framework crate，用旧签名
            // initWithItemContentType（macOS 10.10+ 一直可用），压废弃告警
            #[allow(deprecated)]
            CSSearchableItemAttributeSet::initWithItemContentType(
                CSSearchableItemAttributeSet::alloc(),
                &NSString::from_str(ITEM_CONTENT_TYPE),
            )
        };
        unsafe {
            attribute_set.setTitle(Some(&NSString::from_str(title)));
            if !artist.is_empty() {
                attribute_set.setArtist(Some(&NSString::from_str(artist)));
            }
            // duration 以秒为单位（与前端 Song.duration 一致）
            attribute_set.setDuration(Some(&NSNumber::new_f64(duration)));
            attribute_set.setContentDescription(Some(&NSString::from_str(
                CONTENT_DESCRIPTION,
            )));
        }

        // 条目：uniqueIdentifier=path（回流钥匙），domainIdentifier 隔离
        let item = unsafe {
            CSSearchableItem::initWithUniqueIdentifier_domainIdentifier_attributeSet(
                CSSearchableItem::alloc(),
                Some(&NSString::from_str(path)),
                Some(&NSString::from_str(DOMAIN_IDENTIFIER)),
                &attribute_set,
            )
        };
        let items = NSArray::from_retained_slice(&[item]);

        // 默认索引器（以本应用 bundle identifier 建域）；Apple 标注线程安全，
        // 命令线程直接调用即可
        let index = unsafe { CSSearchableIndex::defaultSearchableIndex() };
        // completion 回调 Apple 允许 nil：索引本身是系统异步任务，失败仅表现为
        // Spotlight 搜不到，不值得为此引入 block2 块与错误上报通路
        unsafe { index.indexSearchableItems_completionHandler(&items, None) };
        Ok(())
    }

    /// 全量删除本应用写入的 Spotlight 条目（队列清空 / 应用退出时调用）
    pub fn clear() -> Result<(), String> {
        let index = unsafe { CSSearchableIndex::defaultSearchableIndex() };
        unsafe { index.deleteAllSearchableItemsWithCompletionHandler(None) };
        Ok(())
    }
}

/// 把当前播放歌曲写入 Spotlight 索引（macOS：CoreSpotlight；其它平台空操作）。
/// 前端在切歌时调用，同 path 重复索引已由前端 watch 去重。
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn spotlight_index_song(
    path: String,
    title: String,
    artist: String,
    duration: f64,
) -> Result<(), CommandError> {
    imp::index_song(&path, &title, &artist, duration)
        .map_err(xianyu_core::error::CommandError::internal)
}

/// 非 mac 平台占位：Spotlight 是 macOS 独有服务
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn spotlight_index_song(
    _path: String,
    _title: String,
    _artist: String,
    _duration: f64,
) -> Result<(), CommandError> {
    Ok(())
}

/// 清空 Spotlight 索引（macOS：CoreSpotlight；其它平台空操作）
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn spotlight_clear() -> Result<(), CommandError> {
    imp::clear().map_err(xianyu_core::error::CommandError::internal)
}

/// 非 mac 平台占位
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn spotlight_clear() -> Result<(), CommandError> {
    Ok(())
}
