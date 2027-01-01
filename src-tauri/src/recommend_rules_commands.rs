//! 日推 / 猜你喜欢纯规则薄壳：只转发 `xianyu_core::music::recommend_match` 单一实现。
//! 无任何文件 IO、网络或平台状态，入参容错（坏 JSON 返回空/0/-1）。

#[tauri::command]
pub fn recommend_extract_release_ts_batch(items_json: String) -> String {
    xianyu_core::music::recommend_match::extract_release_ts_batch_from_json(&items_json)
}

#[tauri::command]
pub fn recommend_pick_guess_match_index(
    target_title: String,
    target_singer: String,
    candidates_json: String,
) -> i64 {
    xianyu_core::music::recommend_match::pick_guess_match_index_from_json(
        &target_title,
        &target_singer,
        &candidates_json,
    )
}
