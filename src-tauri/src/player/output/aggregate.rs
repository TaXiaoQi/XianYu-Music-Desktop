// macOS 聚合设备输出：把多台输出设备合成为一个 Core Audio aggregate device，
// 供 cpal/独占模式作为普通设备选用（播放路径零改动，同步采样与漂移补偿由
// Core Audio 聚合时钟负责）。遵循 coreaudio_exclusive.rs 的手写 FFI 风格（零新依赖）。
//
// 注意：AudioDeviceID 不跨重启有效，聚合设备的销毁按本会话创建的 ID 进行；
// 系统侧持久化聚合设备（Audio MIDI 设置）不受本模块管理。

// 四字符码常量刻意镜像 Core Audio C 头文件命名，便于与 Apple 文档逐名核对。
#![allow(non_upper_case_globals)]

use std::ffi::{c_char, c_void, CString};

#[allow(non_snake_case, non_camel_case_types, dead_code)]
mod ffi {
  use std::os::raw::{c_char, c_void};

  pub type OSStatus = i32;
  pub type AudioObjectID = u32;
  pub type AudioDeviceID = u32;
  pub type AudioObjectPropertyAddress = [u32; 3]; // selector, scope, element

  // 四字符码（大端 'xxxx'）。
  pub const kAudioObjectSystemObject: u32 = 1;
  pub const kAudioHardwarePropertyDevices: u32 = fourcc(b"dev#");
  pub const kAudioObjectPropertyName: u32 = fourcc(b"lnam");
  pub const kAudioDevicePropertyDeviceUID: u32 = fourcc(b"udev");
  pub const kAudioObjectPropertyScopeGlobal: u32 = fourcc(b"glob");
  pub const kAudioObjectPropertyElementMain: u32 = 0;

  const fn fourcc(code: &[u8; 4]) -> u32 {
    ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | (code[3] as u32)
  }

  pub const kCFStringEncodingUTF8: u32 = 0x0800_0100;

  #[link(name = "CoreFoundation", kind = "framework")]
  extern "C" {
    pub static kCFAllocatorDefault: *const c_void;
    pub static kCFTypeDictionaryKeyCallBacks: c_void;
    pub static kCFTypeDictionaryValueCallBacks: c_void;
    pub static kCFTypeArrayCallBacks: c_void;

    pub fn CFStringCreateWithCString(
      alloc: *const c_void,
      c_str: *const c_char,
      encoding: u32,
    ) -> *const c_void;
    pub fn CFStringGetCString(
      cf_str: *const c_void,
      buffer: *mut c_char,
      buffer_size: isize,
      encoding: u32,
    ) -> bool;
    pub fn CFDictionaryCreateMutable(
      alloc: *const c_void,
      capacity: isize,
      key_callbacks: *const c_void,
      value_callbacks: *const c_void,
    ) -> *mut c_void;
    pub fn CFDictionarySetValue(dict: *mut c_void, key: *const c_void, value: *const c_void);
    pub fn CFArrayCreateMutable(
      alloc: *const c_void,
      capacity: isize,
      callbacks: *const c_void,
    ) -> *mut c_void;
    pub fn CFArrayAppendValue(array: *mut c_void, value: *const c_void);
    pub fn CFRelease(cf: *const c_void);
  }

  #[link(name = "CoreAudio", kind = "framework")]
  extern "C" {
    pub fn AudioHardwareCreateAggregateDevice(
      info_dictionary: *const c_void,
      out_device_id: *mut AudioDeviceID,
    ) -> OSStatus;
    pub fn AudioHardwareDestroyAggregateDevice(device_id: AudioDeviceID) -> OSStatus;
    pub fn AudioObjectGetPropertyDataSize(
      object_id: AudioObjectID,
      address: *const AudioObjectPropertyAddress,
      qualifier_data_size: u32,
      qualifier_data: *const c_void,
      out_data_size: *mut u32,
    ) -> OSStatus;
    pub fn AudioObjectGetPropertyData(
      object_id: AudioObjectID,
      address: *const AudioObjectPropertyAddress,
      qualifier_data_size: u32,
      qualifier_data: *const c_void,
      io_data_size: *mut u32,
      out_data: *mut c_void,
    ) -> OSStatus;
  }
}

use ffi::*;

/// CFString 帮助函数：Rust 字符串 → CFString（调用方负责 CFRelease）。
unsafe fn cf_string(value: &str) -> *const c_void {
  let c_str = CString::new(value).unwrap_or_default();
  unsafe { CFStringCreateWithCString(kCFAllocatorDefault, c_str.as_ptr(), kCFStringEncodingUTF8) }
}

/// CFString → Rust 字符串。
unsafe fn cf_string_to_string(cf_str: *const c_void) -> Option<String> {
  if cf_str.is_null() {
    return None;
  }
  let mut buffer = [0u8; 512];
  let ok = unsafe {
    CFStringGetCString(
      cf_str,
      buffer.as_mut_ptr().cast::<c_char>(),
      buffer.len() as isize,
      kCFStringEncodingUTF8,
    )
  };
  if ok {
    let end = buffer.iter().position(|&b| b == 0).unwrap_or(buffer.len());
    Some(String::from_utf8_lossy(&buffer[..end]).into_owned())
  } else {
    None
  }
}

/// 属性地址帮助函数。
unsafe fn property_address(selector: u32) -> AudioObjectPropertyAddress {
  [selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain]
}

/// 枚举全部输出相关音频设备（含内建/外接；聚合设备创建后也会出现）。
fn list_audio_devices() -> Result<Vec<(AudioDeviceID, String, Option<String>)>, String> {
  unsafe {
    let address = property_address(kAudioHardwarePropertyDevices);
    let mut size: u32 = 0;
    let status = AudioObjectGetPropertyDataSize(
      kAudioObjectSystemObject,
      &address,
      0,
      std::ptr::null(),
      &mut size,
    );
    if status != 0 {
      return Err(format!("AudioObjectGetPropertyDataSize(devices) failed: {status}"));
    }
    let count = (size / std::mem::size_of::<AudioDeviceID>()) as usize;
    let mut ids = vec![0u32; count.max(1)];
    let mut io_size = size;
    let status = AudioObjectGetPropertyData(
      kAudioObjectSystemObject,
      &address,
      0,
      std::ptr::null(),
      &mut io_size,
      ids.as_mut_ptr().cast::<c_void>(),
    );
    if status != 0 {
      return Err(format!("AudioObjectGetPropertyData(devices) failed: {status}"));
    }
    let ids = &ids[..(io_size as usize / std::mem::size_of::<AudioDeviceID>())];

    let mut out = Vec::with_capacity(ids.len());
    for &id in ids {
      let name_address = property_address(kAudioObjectPropertyName);
      let mut name_ref: *const c_void = std::ptr::null();
      let mut name_size = std::mem::size_of::<*const c_void>() as u32;
      let name_status = AudioObjectGetPropertyData(
        id,
        &name_address,
        0,
        std::ptr::null(),
        &mut name_size,
        (&mut name_ref as *mut *const c_void).cast::<c_void>(),
      );
      let name = if name_status == 0 && !name_ref.is_null() {
        unsafe { cf_string_to_string(name_ref) }
      } else {
        None
      };
      if name_ref.is_null() {
        unsafe { CFRelease(name_ref) };
      }

      let uid_address = property_address(kAudioDevicePropertyDeviceUID);
      let mut uid_ref: *const c_void = std::ptr::null();
      let mut uid_size = std::mem::size_of::<*const c_void>() as u32;
      let uid_status = AudioObjectGetPropertyData(
        id,
        &uid_address,
        0,
        std::ptr::null(),
        &mut uid_size,
        (&mut uid_ref as *mut *const c_void).cast::<c_void>(),
      );
      let uid = if uid_status == 0 && !uid_ref.is_null() {
        unsafe { cf_string_to_string(uid_ref) }
      } else {
        None
      };
      if uid_ref.is_null() {
        unsafe { CFRelease(uid_ref) };
      }

      if let Some(name) = name {
        out.push((id, name, uid));
      }
    }
    Ok(out)
  }
}

/// 按设备名解析子设备 UID（前端拿到的输出设备名即 cpal 设备名）。
fn resolve_sub_device_uids(sub_device_names: &[String]) -> Result<Vec<String>, String> {
  let devices = list_audio_devices()?;
  let mut uids = Vec::with_capacity(sub_device_names.len());
  for name in sub_device_names {
    let matched = devices
      .iter()
      .find(|(_, device_name, _)| device_name.eq_ignore_ascii_case(name))
      .ok_or_else(|| format!("未找到输出设备：{name}"))?;
    let uid = matched
      .2
      .clone()
      .ok_or_else(|| format!("设备缺少 UID，无法聚合：{name}"))?;
    uids.push(uid);
  }
  Ok(uids)
}

/// 创建聚合设备；返回 (复合设备 ID, 复合设备名)。
/// 复合设备名即 cpal 枚举里的设备名，可直接 set_output_device。
pub fn create_aggregate_device(
  name: &str,
  sub_device_names: &[String],
) -> Result<(u32, String), String> {
  if sub_device_names.len() < 2 {
    return Err("聚合设备至少需要两台输出设备".into());
  }
  let sub_uids = resolve_sub_device_uids(sub_device_names)?;

  unsafe {
    let dict = CFDictionaryCreateMutable(
      kCFAllocatorDefault,
      0,
      &kCFTypeDictionaryKeyCallBacks,
      &kCFTypeDictionaryValueCallBacks,
    );
    if dict.is_null() {
      return Err("CFDictionaryCreateMutable 失败".into());
    }

    let composite_name = if name.trim().is_empty() {
      format!("XianYu 聚合 {} 台设备", sub_device_names.len())
    } else {
      name.trim().to_string()
    };
    let name_key = cf_string("name");
    let name_value = cf_string(&composite_name);
    let uid_list_key = cf_string("subdevices");
    let uid_array = CFArrayCreateMutable(kCFAllocatorDefault, 0, &kCFTypeArrayCallBacks);
    let mut created = Vec::new();
    created.push(name_key);
    created.push(name_value);
    created.push(uid_list_key);
    if uid_array.is_null() {
      for ptr in &created {
        unsafe { CFRelease(*ptr) };
      }
      unsafe { CFRelease(dict) };
      return Err("CFArrayCreateMutable 失败".into());
    }
    for uid in &sub_uids {
      let uid_value = cf_string(uid);
      created.push(uid_value);
      unsafe { CFArrayAppendValue(uid_array, uid_value) };
    }
    unsafe {
      CFDictionarySetValue(dict, name_key, name_value);
      CFDictionarySetValue(dict, uid_list_key, uid_array);
    }

    let mut composite_id: AudioDeviceID = 0;
    let status = AudioHardwareCreateAggregateDevice(dict, &mut composite_id);
    for ptr in &created {
      unsafe { CFRelease(*ptr) };
    }
    unsafe { CFRelease(uid_array) };
    unsafe { CFRelease(dict) };
    if status != 0 {
      return Err(format!("AudioHardwareCreateAggregateDevice failed: {status}"));
    }
    Ok((composite_id, composite_name))
  }
}

/// 销毁本会话创建的聚合设备。
pub fn destroy_aggregate_device(composite_device_id: u32) -> Result<(), String> {
  let status = unsafe { AudioHardwareDestroyAggregateDevice(composite_device_id) };
  if status != 0 {
    return Err(format!("AudioHardwareDestroyAggregateDevice failed: {status}"));
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn rejects_single_device() {
    let result = create_aggregate_device("test", &["仅一台".to_string()]);
    assert!(result.is_err());
  }
}
