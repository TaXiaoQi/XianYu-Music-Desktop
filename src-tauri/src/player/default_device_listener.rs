//! 系统默认输出设备热切换监听（仅 macOS）。
//!
//! Core Audio `AudioObjectAddPropertyListenerBlock` 监听
//! `kAudioHardwarePropertyDefaultOutputDevice`：回调只在 dispatch 队列上
//! 记录事件时间戳（不阻塞、不做重建），去抖 500ms 后由常驻线程投递
//! `AudioCommand::DefaultDeviceChanged`，播放线程据此整体重建输出链
//! （独占会话 teardown→重协商→按进度恢复，共享模式重建 stream）。

use super::types::AudioCommand;
use crate::player::output::coreaudio_exclusive::ffi::{
  AudioObjectAddPropertyListenerBlock, AudioObjectPropertyAddress, AudioObjectID, OSStatus,
  kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyElementMain,
  kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject,
};
use std::os::raw::c_void;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// 去抖窗口：等设备枚举/混音器稳定后再触发重建。
const DEBOUNCE: Duration = Duration::from_millis(500);

/// 事件时间戳槽：监听回调写入，去抖线程消费。
struct DebounceSlot {
  last_event: Mutex<Option<Instant>>,
  signal: Condvar,
}

pub(crate) type ListenerBlock =
  unsafe extern "C" fn(u32, *const AudioObjectPropertyAddress, *mut c_void);

extern "C" {
  // libdispatch（libSystem 自带）：监听回调需要串行队列。
  fn dispatch_queue_create(label: *const std::os::raw::c_char, attr: *const c_void) -> *mut c_void;
}

unsafe extern "C" fn default_device_changed_callback(
  _number_addresses: u32,
  _addresses: *const AudioObjectPropertyAddress,
  client_data: *mut c_void,
) {
  let slot = &*(client_data as *const DebounceSlot);
  if let Ok(mut guard) = slot.last_event.lock() {
    *guard = Some(Instant::now());
    slot.signal.notify_all();
  }
}

/// 注册系统默认输出设备变更监听并启动去抖投递线程。
/// 注册失败仅记录日志（跟随逻辑仍保留原有轮询兜底），不影响播放。
pub(crate) fn spawn_default_device_listener(command_tx: Sender<AudioCommand>) {
  static REGISTERED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
  if REGISTERED.swap(true, std::sync::atomic::Ordering::Relaxed) {
    return;
  }

  let slot = Arc::new(DebounceSlot {
    last_event: Mutex::new(None),
    signal: Condvar::new(),
  });

  let address = AudioObjectPropertyAddress {
    mSelector: kAudioHardwarePropertyDefaultOutputDevice,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain,
  };
  unsafe {
    let queue = dispatch_queue_create(b"xianyu.default-device-listener\0".as_ptr().cast(), std::ptr::null());
    let status: OSStatus = AudioObjectAddPropertyListenerBlock(
      kAudioObjectSystemObject as AudioObjectID,
      &address,
      queue,
      default_device_changed_callback,
      // 进程生命周期监听：client_data 有意泄漏，随进程回收
      Arc::into_raw(slot.clone()) as *mut c_void,
    );
    if status != 0 {
      eprintln!("[default_device] 注册默认输出设备监听失败: {status}（回退轮询跟随）");
      REGISTERED.store(false, std::sync::atomic::Ordering::Relaxed);
      return;
    }
  }

  // 去抖投递线程：最后一次事件 500ms 后投递 DefaultDeviceChanged。
  std::thread::Builder::new()
    .name("default-device-debounce".into())
    .spawn(move || loop {
      let mut guard = match slot.last_event.lock() {
        Ok(guard) => guard,
        Err(_) => return,
      };
      loop {
        match *guard {
          Some(at) if at.elapsed() >= DEBOUNCE => break,
          Some(at) => {
            let (next, _timeout) = slot
              .signal
              .wait_timeout(guard, DEBOUNCE.saturating_sub(at.elapsed()))
              .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard = next;
          }
          None => {
            let (next, _timeout) = slot
              .signal
              .wait_timeout(guard, Duration::from_secs(3600))
              .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard = next;
          }
        }
      }
      *guard = None;
      drop(guard);
      let _ = command_tx.send(AudioCommand::DefaultDeviceChanged);
    })
    .ok();
}
