// 曲库查询公共适配：后台线程池执行数据库查询。

use crate::database::DbState;

pub(super) async fn run_with_db<T, F>(db_state: &DbState, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut rusqlite::Connection) -> Result<T, String> + Send + 'static,
{
    let pooled = db_state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = pooled.lock().map_err(|e| e.to_string())?;
        task(&mut guard)
    })
    .await
    .map_err(|e| e.to_string())?
}
