use std::time::Duration;

use super::*;

const TEST_SCRIPT: &str = r#"
module.exports = {
  platform: 'test',
  version: '1.0.0',
  async spin(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
    return 'spun';
  },
  async ping(v) { return v; },
  async never() { return new Promise(() => {}); }
};
"#;

#[tokio::test]
async fn plugins_run_on_independent_threads() {
    let engine = Arc::new(PluginEngine::with_emitter(None, None));
    assert!(engine.load_musicfree("a", TEST_SCRIPT, "{}").await.ok);
    assert!(engine.load_musicfree("b", TEST_SCRIPT, "{}").await.ok);

    let engine_a = engine.clone();
    let spin_task =
        tokio::spawn(async move { engine_a.call("a", "spin", "[700]", None, 5000).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let started = std::time::Instant::now();
    let ping_b = engine.call("b", "ping", r#"["ok"]"#, None, 1000).await;
    assert!(ping_b.ok, "{:?}", ping_b.error);
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "B 被 A 阻塞了 {}ms",
        started.elapsed().as_millis()
    );
    let spin = spin_task.await.unwrap();
    assert!(spin.ok, "{:?}", spin.error);
    assert_eq!(spin.data, Some(serde_json::json!("spun")));

    // A 超时/中断只销毁 A，B 仍正常
    let hang = engine.call("a", "spin", "[60000]", None, 150).await;
    assert!(!hang.ok);
    let ping2 = engine.call("b", "ping", r#"["alive"]"#, None, 1000).await;
    assert!(ping2.ok, "{:?}", ping2.error);
    assert_eq!(ping2.data, Some(serde_json::json!("alive")));
    engine.unload("b").await;
}

#[tokio::test]
async fn unloading_hanging_plugin_is_prompt_and_isolated() {
    let engine = Arc::new(PluginEngine::with_emitter(None, None));
    assert!(engine.load_musicfree("hang", TEST_SCRIPT, "{}").await.ok);
    assert!(engine.load_musicfree("ok", TEST_SCRIPT, "{}").await.ok);

    let engine_call = engine.clone();
    let call_task =
        tokio::spawn(async move { engine_call.call("hang", "never", "[]", None, 60_000).await });
    tokio::time::sleep(Duration::from_millis(100)).await;

    let unloaded = tokio::time::timeout(Duration::from_secs(3), engine.unload("hang")).await;
    assert!(unloaded.is_ok(), "unload 被挂起调用阻塞");
    let call_result = tokio::time::timeout(Duration::from_secs(3), call_task)
        .await
        .expect("挂起调用应随卸载结束")
        .expect("call task join");
    assert!(!call_result.ok, "卸载后在途调用应失败");

    let ping = engine.call("ok", "ping", r#"["still"]"#, None, 1000).await;
    assert!(ping.ok, "{:?}", ping.error);
    assert_eq!(ping.data, Some(serde_json::json!("still")));
    engine.unload("ok").await;
}

#[tokio::test]
async fn reload_cancels_inflight_call_and_swaps_worker() {
    let engine = Arc::new(PluginEngine::with_emitter(None, None));
    assert!(engine.load_musicfree("p", TEST_SCRIPT, "{}").await.ok);
    let engine_call = engine.clone();
    let call_task =
        tokio::spawn(async move { engine_call.call("p", "never", "[]", None, 60_000).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let reloaded = tokio::time::timeout(
        Duration::from_secs(3),
        engine.load_musicfree("p", TEST_SCRIPT, "{}"),
    )
    .await
    .expect("重载被旧实例挂起调用阻塞");
    assert!(reloaded.ok, "{:?}", reloaded.error);
    let old = tokio::time::timeout(Duration::from_secs(3), call_task)
        .await
        .expect("旧调用应随旧实例销毁结束")
        .expect("old call join");
    assert!(!old.ok);
    let ping = engine.call("p", "ping", r#"["new"]"#, None, 1000).await;
    assert!(ping.ok, "{:?}", ping.error);
    assert_eq!(ping.data, Some(serde_json::json!("new")));
    engine.unload("p").await;
}
