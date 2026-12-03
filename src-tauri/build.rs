fn main() {
  println!("cargo:rerun-if-changed=icons/");
  println!("cargo:rerun-if-changed=vendor/alac-encoder/");
  build_alac_encoder();
  tauri_build::build()
}

/// 编译 vendor/alac-encoder（Apple 官方 ALAC 编码器源，Apache-2.0）。
/// ALACEncoder.cpp 是 C++ 源，cc 按扩展名自动选 C++ 编译器；其余为 C。
/// 产物静态链入本 crate，供 airplay/alac.rs 的 FFI shim 调用。
fn build_alac_encoder() {
  let mut build = cc::Build::new();
  build
    .include("vendor/alac-encoder")
    .include("vendor/alac-encoder/codec")
    .file("vendor/alac-encoder/shim.cpp")
    .file("vendor/alac-encoder/ALACEncoder.cpp")
    .file("vendor/alac-encoder/ag_enc.c")
    .file("vendor/alac-encoder/dp_enc.c")
    .file("vendor/alac-encoder/matrix_enc.c")
    // 解码器（AirPlay 接收端）：shim_dec.cpp 封装 + Apple 官方解码源；
    // ag_dec.c 同时提供 shim.cpp 原本补齐的 AG 参数符号（编解码共用）
    .file("vendor/alac-encoder/shim_dec.cpp")
    .file("vendor/alac-encoder/codec/ALACDecoder.cpp")
    .file("vendor/alac-encoder/codec/ag_dec.c")
    .file("vendor/alac-encoder/codec/dp_dec.c")
    .file("vendor/alac-encoder/codec/matrix_dec.c")
    .file("vendor/alac-encoder/EndianPortable.c")
    .file("vendor/alac-encoder/ALACBitUtilities.c")
    // ALACEncoder.cpp 内含多字符常量 'dpge'（Windows 编译器会告警，不影响语义）
    .warnings(false)
    // Apple 源为 Mac 平台所写：补齐跨编译器缺口（MSVC 无 __x86_64__、
    // ALACEncoder.cpp 大量使用 Mac 的 nil；见 vendor/alac-encoder/ReadMe.txt）
    .define("nil", Some("NULL"))
    .define("TARGET_RT_LITTLE_ENDIAN", Some("1"))
    .flag_if_supported("-Wno-multichar");
  build.compile("alac_encoder");
  // ALACEncoder.cpp/shim.cpp 是 C++：链接阶段需要 C++ 标准库，否则
  // 可执行文件链接（cargo test/binary）报 operator new/vtable 未定义。
  // dylib 链接允许未解析符号所以 cargo build --lib 不报错，具误导性。
  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
    println!("cargo:rustc-link-lib=c++");
  } else if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
    println!("cargo:rustc-link-lib=stdc++");
  }
}
