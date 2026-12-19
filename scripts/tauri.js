#!/usr/bin/env node
/**
 * Tauri 统一构建分发器 —— npm run tauri <命令> [架构] [额外参数...]
 *
 * 参考移动端 scripts/dev.ps1 的「单入口自定义指令」风格，把桌面端全部
 * Tauri 命令收敛到一个跨平台（Windows / macOS / Linux）分发脚本：
 *
 *   tauri dev                # 开发者调试（自动适配当前平台配置）
 *   tauri build              # 正式版包：当前平台 x86 + arm64 一起打
 *   tauri build arm64        # 正式版包：当前平台仅 ARM64
 *   tauri build x86          # 正式版包：当前平台仅 x86_64
 *   tauri msix               # 微软商店 MSIX：x64 + ARM64 一起打
 *   tauri msix arm64         # 微软商店 MSIX：仅 ARM64
 *   tauri msix x86           # 微软商店 MSIX：仅 x64
 *
 * 直接键入 `tauri ...` 需先执行一次 `npm link`（把 package.json 的 bin 注册
 * 为全局命令）；等价的 npm 调用形式为 `npm run tauri <命令> [架构]`。
 *
 * 架构别名：x86 / x64 / x86_64 等价，arm64 / aarch64 等价；多余参数原样
 * 转发给 tauri CLI（如 --debug）。
 *
 * 各平台行为：
 *   - dev：Windows 用 tauri.dev.conf.json，macOS 用 tauri.dev.macos.conf.json，
 *     Linux 用默认 tauri.conf.json；启动前先 sync-version 同步版本号。
 *   - build：Windows x64 直接 tauri build，ARM64 自动补齐交叉工具链 PATH
 *     （clang-cl / cmake，与原 build-arm64.js 同款机制）；macOS 两个架构走
 *     rustup target add + --target + tauri.macos.conf.json；Linux 复用
 *     build-linux.js（Windows 上自动经 WSL，Linux 原生执行）。
 *   - msix：仅 Windows，经 @choochmeque/tauri-windows-bundle + msix-bridge.js，
 *     ARM64 的工具链 PATH 由 msix-bridge.js 自动补齐。
 *
 * 产物归档沿用 move-bundles.js / move-msix.js（releases/<平台>/）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const isWin = os.platform() === 'win32';
const isMac = os.platform() === 'darwin';

// ARM64 交叉编译工具链（clang-cl 编 ring、cmake 编 opus）不在默认 PATH，
// 仅在构建会话内临时补齐，不改系统环境；x64 构建无感知。
function injectArm64ToolchainPath() {
  const extraPaths = [
    path.join(os.homedir(), '.cargo', 'bin'),
    String.raw`C:\Program Files\LLVM\bin`,
    String.raw`C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin`,
  ].filter((p) => fs.existsSync(p));
  if (extraPaths.length > 0) {
    const sep = isWin ? ';' : ':';
    process.env.PATH = `${extraPaths.join(sep)}${sep}${process.env.PATH ?? ''}`;
  }
}

function run(cmd, args = [], { shell = false } = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell, cwd: projectRoot });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// 直接以 node 调 @tauri-apps/cli，不依赖 PATH 里有没有 tauri
function tauri(args) {
  const cli = path.join(projectRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  run(process.execPath, [cli, ...args]);
}

function syncVersion() {
  run(process.execPath, [path.join(__dirname, 'sync-version.js')]);
}

function moveBundles() {
  run(process.execPath, [path.join(__dirname, 'move-bundles.js'), '--force']);
}

// ---------- 命令实现 ----------

function doDev(extraArgs) {
  syncVersion();
  const conf = isMac
    ? 'src-tauri/tauri.dev.macos.conf.json'
    : isWin
      ? 'src-tauri/tauri.dev.conf.json'
      : null;
  tauri(conf ? ['dev', '--config', conf, ...extraArgs] : ['dev', ...extraArgs]);
}

// Windows 官网版单架构构建（targetTriple: x64 / arm64）
function buildWindowsArch(arch) {
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  if (arch === 'arm64') injectArm64ToolchainPath();
  tauri(['build', '--target', triple]);
  moveBundles();
}

function doBuild(arch, extraArgs) {
  syncVersion();
  if (isWin) {
    const arches = arch ? [arch] : ['x64', 'arm64'];
    for (const a of arches) buildWindowsArch(a);
  } else if (isMac) {
    const arches = arch ? [arch] : ['x64', 'arm64'];
    for (const a of arches) {
      const triple = a === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
      run('rustup', ['target', 'add', triple]);
      // lilv 库闭包打包进 bin/<name>-<triple>（externalBin 需要，先于 tauri build）
      run(process.execPath, [path.join(__dirname, 'bundle-macos-lilv.js')]);
      tauri(['build', '--target', triple, '--config', 'src-tauri/tauri.macos.conf.json', ...extraArgs]);
      // 去掉 hardened runtime 标志的重签名 + 接管 DMG 生成（move-bundles 之前）
      run(process.execPath, [path.join(__dirname, 'sign-macos-app.js')]);
      moveBundles();
    }
  } else {
    // Linux：复用 build-linux.js（Windows 上自动转发 WSL，Linux 上原生执行）
    if (arch) {
      run(process.execPath, [path.join(__dirname, 'build-linux.js'), arch === 'arm64' ? 'arm64' : 'x64']);
    } else {
      run(process.execPath, [path.join(__dirname, 'build-linux.js'), 'x64']);
      run(process.execPath, [path.join(__dirname, 'build-linux.js'), 'arm64']);
    }
  }
}

// MSIX 商店版（仅 Windows）。x64 与 ARM64 两条流水线串行，
// ARM64 的交叉工具链 PATH 由 msix-bridge.js 自动补齐。
// 直接以 node 调 @choochmeque/tauri-windows-bundle 的 CLI 入口，
// 不依赖 PATH 里有没有 tauri-windows-bundle（全局 `tauri` 命令下
// node_modules/.bin 不在 PATH，只有 npm run 才会注入）。
function doMsix(arch) {
  if (!isWin) {
    console.error('[tauri] msix 仅支持在 Windows 上构建。');
    process.exit(1);
  }
  syncVersion();
  const bundleCli = path.join(
    projectRoot,
    'node_modules',
    '@choochmeque',
    'tauri-windows-bundle',
    'dist',
    'cli.js',
  );
  if (!fs.existsSync(bundleCli)) {
    console.error(
      `[tauri] 未找到 ${path.relative(projectRoot, bundleCli)}，请先安装依赖（pnpm install / npm install）。`,
    );
    process.exit(1);
  }
  const arches = arch ? [arch] : ['x64', 'arm64'];
  for (const a of arches) {
    const archArgs = a === 'arm64' ? ['--arch', 'arm64'] : [];
    run(process.execPath, [
      bundleCli,
      'build',
      '--runner',
      'node scripts/msix-bridge.js',
      ...archArgs,
    ]);
    run(process.execPath, [path.join(__dirname, 'move-msix.js')]);
  }
}

// ---------- 参数解析 ----------

const USAGE = `用法: tauri <命令> [架构] [额外参数...]  （等价: npm run tauri <命令> [架构]）

命令:
  dev          开发者调试（自动适配 Windows / macOS / Linux）
  build        正式版包，当前平台 x86 + arm64 一起打
  msix         微软商店包（仅 Windows），x64 + ARM64 一起打

架构（可选，build / msix 用）:
  x86 | x64    仅打 x86_64 包
  arm64        仅打 ARM64 包

示例:
  tauri dev
  tauri build              # 当前平台双架构
  tauri build arm64        # 当前平台仅 ARM64
  tauri msix               # MSIX 双架构
  tauri msix x86           # MSIX 仅 x64
`;

const argv = process.argv.slice(2);
const command = argv[0];
const rest = argv.slice(1);

// 识别架构参数（允许 x86/x64/x86_64/arm64/aarch64），其余参数转发给 tauri CLI
const ARCH_ALIASES = { x86: 'x64', x64: 'x64', 'x86_64': 'x64', arm64: 'arm64', aarch64: 'arm64' };
let arch = null;
const extraArgs = [];
for (const a of rest) {
  const norm = ARCH_ALIASES[a.toLowerCase()];
  if (norm && !a.startsWith('-')) {
    if (arch && norm !== arch) {
      console.error(`[tauri] 同时指定了两种架构（${arch} 与 ${norm}），只能选一个。`);
      process.exit(1);
    }
    arch = norm;
  } else {
    extraArgs.push(a);
  }
}

switch (command) {
  case 'dev':
    doDev(extraArgs);
    break;
  case 'build':
    doBuild(arch, extraArgs);
    break;
  case 'msix':
    if (extraArgs.length > 0) {
      console.error(`[tauri] msix 不支持额外参数: ${extraArgs.join(' ')}`);
      process.exit(1);
    }
    doMsix(arch);
    break;
  default:
    console.log(USAGE);
    process.exit(command ? 1 : 0);
}
