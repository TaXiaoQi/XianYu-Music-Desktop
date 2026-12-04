#!/usr/bin/env node

/**
 * macOS 打包前动态库处理（tauri beforeBundleCommand，仅 darwin 生效）
 *
 * 问题：lilv-sys 链接系统 Homebrew 的 liblilv-0.0.dylib，主二进制里留下
 * 构建机的绝对路径（如 /Users/<user>/homebrew/opt/lilv/lib/...）。
 * 1) 换机器运行时该路径不存在，直接 dyld 崩溃（Library missing）；
 * 2) 即使路径存在，Homebrew 库的签名 Team ID 与本应用不一致，
 *    macOS 库验证（library validation）会直接终止进程。
 *
 * 方案：把 lilv 及其依赖闭包（serd/sord/sratom/zix）复制进
 * src-tauri/bin/<name>-<target-triple>，经 externalBin 进入
 * Contents/MacOS；再用 install_name_tool 把主二进制和各 dylib 内的
 * Homebrew 绝对路径改为 @executable_path/<name>，最后 ad-hoc 签名。
 * tauri 打包时会对 Contents/MacOS 下所有文件统一重签名。
 *
 * 对应 externalBin 列表见 tauri.macos.conf.json，两处需保持一致。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcTauriDir = path.resolve(__dirname, '..', 'src-tauri');

if (process.platform !== 'darwin') {
  process.exit(0);
}

const triple =
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  (process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin');

const home = os.homedir();

function lilvCandidates() {
  const base =
    triple === 'x86_64-apple-darwin'
      ? ['/usr/local/opt/lilv/lib', '/usr/local/lib']
      : ['/opt/homebrew/opt/lilv/lib', path.join(home, 'homebrew/opt/lilv/lib')];
  const candidates = [...base, '/opt/local/lib'];
  try {
    const prefix = execFileSync('brew', ['--prefix', 'lilv'], {
      encoding: 'utf8',
    }).trim();
    if (prefix) candidates.push(path.join(prefix, 'lib'));
  } catch {
    /* brew 不在 PATH 时忽略 */
  }
  return candidates;
}

function otoolDeps(dylibPath) {
  const out = execFileSync('otool', ['-L', dylibPath], { encoding: 'utf8' });
  return out
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(' ')[0])
    .filter(Boolean);
}

function isSystemLib(dep) {
  return (
    dep.startsWith('/System/') ||
    dep.startsWith('/usr/lib/') ||
    dep.startsWith('@') ||
    dep.startsWith('/opt/rocm')
  );
}

// 1. 定位 lilv
const candidates = lilvCandidates();
const lilvDir = candidates.find((dir) => {
  const p = path.join(dir, 'liblilv-0.0.dylib');
  return fs.existsSync(p);
});
if (!lilvDir) {
  console.error(
    `bundle-macos-lilv: 未找到 liblilv-0.0.dylib，尝试过:\n  ${candidates.join('\n  ')}\n` +
      '请先 brew install lilv（需与目标架构一致）。'
  );
  process.exit(1);
}

// 2. 收集依赖闭包：从主二进制引用的非系统 dylib 出发递归
const binCandidates = [
  path.join(srcTauriDir, 'target', triple, 'release', '弦予音乐'),
  path.join(srcTauriDir, 'target', 'release', '弦予音乐'),
];
const mainBinary = binCandidates.find((p) => fs.existsSync(p));
if (!mainBinary) {
  console.error(
    `bundle-macos-lilv: 未找到主二进制:\n  ${binCandidates.join('\n  ')}`
  );
  process.exit(1);
}

const closure = new Map(); // depPath -> { src, base }
const queue = [];

for (const dep of otoolDeps(mainBinary)) {
  if (!isSystemLib(dep) && fs.existsSync(dep)) queue.push(dep);
}
while (queue.length) {
  const dep = queue.shift();
  if (closure.has(dep)) continue;
  closure.set(dep, {
    src: dep,
    base: path.basename(dep),
  });
  for (const sub of otoolDeps(dep)) {
    if (!isSystemLib(sub) && fs.existsSync(sub) && !closure.has(sub)) {
      queue.push(sub);
    }
  }
}

if (closure.size === 0) {
  console.log('bundle-macos-lilv: 主二进制无外部动态库依赖，跳过');
  process.exit(0);
}
console.log(
  `bundle-macos-lilv: 需打包 ${closure.size} 个动态库（来自 ${lilvDir}）:`
);

const binDir = path.join(srcTauriDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });

// 3. 复制到 bin/<name>-<triple>（tauri externalBin 约定）
for (const { src, base } of closure.values()) {
  const dest = path.join(binDir, `${base}-${triple}`);
  // Homebrew dylib 为只读（0444），copyFileSync 会继承该权限，
  // 下次运行覆盖时将 EACCES，故先删除旧文件再复制并赋常规权限
  fs.rmSync(dest, { force: true });
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o644);
  console.log(`  ${base} -> ${dest}`);
}

// 4. 修正各 dylib：-id 与内部依赖改为 @executable_path，随后 ad-hoc 签名
for (const { base } of closure.values()) {
  const dest = path.join(binDir, `${base}-${triple}`);
  try {
    execFileSync('install_name_tool', ['-id', `@executable_path/${base}`, dest]);
    for (const sub of otoolDeps(dest)) {
      if (isSystemLib(sub)) continue;
      if (closure.has(sub)) {
        execFileSync('install_name_tool', [
          '-change',
          sub,
          `@executable_path/${closure.get(sub).base}`,
          dest,
        ]);
      }
    }
  } catch (err) {
    console.error(`bundle-macos-lilv: install_name_tool 处理 ${base} 失败: ${err.message}`);
    process.exit(1);
  }
  execFileSync('codesign', ['--force', '--sign', '-', dest], { stdio: 'pipe' });
  console.log(`  fixed + signed: ${base}`);
}

// 5. 主二进制：Homebrew 绝对路径改为 @executable_path
for (const dep of otoolDeps(mainBinary)) {
  if (isSystemLib(dep)) continue;
  const entry = closure.get(dep);
  if (!entry) continue;
  execFileSync('install_name_tool', [
    '-change',
    dep,
    `@executable_path/${entry.base}`,
    mainBinary,
  ]);
  console.log(`  main binary: ${dep} -> @executable_path/${entry.base}`);
}
execFileSync('codesign', ['--force', '--sign', '-', mainBinary], {
  stdio: 'pipe',
});
console.log('bundle-macos-lilv: 完成（主二进制已改写并 ad-hoc 签名）');
