#!/usr/bin/env node

/**
 * macOS .app 重签名 + DMG 打包脚本（在 tauri build 之后、move-bundles.js 之前运行）
 *
 * 背景：tauri-bundler 对 macOS 统一使用 `--options runtime`（hardened runtime）
 * 签名，而本项目无开发者证书，identity "-"（ad-hoc）时主程序带 runtime 标志。
 * macOS 26+ 的库验证会拒绝向「ad-hoc + hardened runtime」进程映射任何非系统
 * dylib（报误导性的 "different Team IDs"），应用启动即崩，无法通过捆绑 dylib
 * 解决。实测：主二进制去掉 runtime 标志后即可正常加载 ad-hoc 签名的 dylib。
 *
 * tauri 没有关闭 runtime 标志的配置项，且 DMG 在签名后于 tauri 内部生成，
 * 钩子时序上无法插入重签名，故本脚本接管 DMG 生成：
 *   1. 对 bundle/macos/<app>/Contents/MacOS 下所有 Mach-O 统一 ad-hoc 签名
 *      （不带 runtime）；
 *   2. 对 .app 整体重签名，保证资源密封一致；
 *   3. hdiutil 生成 UDZO DMG，命名对齐 tauri 产物（弦予音乐_<版本>_<arch>.dmg），
 *      供 move-bundles.js 归档到 releases/macos。
 *
 * 配套修改：tauri.macos.conf.json 的 bundle.targets 必须仅为 ["app"]。
 * 仅处理最近 30 分钟内生成的 .app（避免误签旧产物），无新产物时直接跳过。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetRoot = path.join(rootDir, 'src-tauri', 'target');

if (process.platform !== 'darwin') {
  process.exit(0);
}

const FRESH_THRESHOLD_MS = 30 * 60 * 1000;
const now = Date.now();

function readAppVersion() {
  const content = fs.readFileSync(path.join(rootDir, 'version.ts'), 'utf8');
  const match = content.match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!match) {
    console.error('sign-macos-app: version.ts 中未找到 APP_VERSION');
    process.exit(1);
  }
  return match[1];
}

function signAdhoc(p) {
  // 不带 --options runtime：ad-hoc + hardened runtime 在 macOS 26+ 上
  // 无法加载非系统 dylib（库验证 Team ID 校验），见文件头注释
  execFileSync('codesign', ['--force', '--sign', '-', p], { stdio: 'pipe' });
}

// tauri dmg 产物命名：aarch64 → aarch64，x86_64 → x64
const TRIPLES = [
  { triple: 'aarch64-apple-darwin', archToken: 'aarch64' },
  { triple: 'x86_64-apple-darwin', archToken: 'x64' },
];

const version = readAppVersion();
let handled = 0;

for (const { triple, archToken } of TRIPLES) {
  const appPath = path.join(
    targetRoot,
    triple,
    'release',
    'bundle',
    'macos',
    '弦予音乐.app'
  );
  if (!fs.existsSync(appPath)) continue;

  let stat;
  try {
    stat = fs.statSync(appPath);
  } catch {
    continue;
  }
  if (now - stat.mtimeMs > FRESH_THRESHOLD_MS) continue;

  console.log(`sign-macos-app: 重签名 ${appPath}`);
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  for (const entry of fs.readdirSync(macOsDir)) {
    const p = path.join(macOsDir, entry);
    try {
      execFileSync('codesign', ['--display', p], { stdio: 'pipe' });
    } catch {
      // 非 Mach-O 文件（不太可能出现在 MacOS 目录）跳过
      continue;
    }
    signAdhoc(p);
    console.log(`  signed: ${entry}`);
  }
  signAdhoc(appPath);

  // 生成 DMG（命名对齐 tauri：弦予音乐_<版本>_<arch>.dmg）
  const dmgDir = path.join(
    targetRoot,
    triple,
    'release',
    'bundle',
    'dmg'
  );
  fs.mkdirSync(dmgDir, { recursive: true });
  const dmgPath = path.join(dmgDir, `弦予音乐_${version}_${archToken}.dmg`);
  console.log(`sign-macos-app: 生成 ${dmgPath}`);
  execFileSync(
    'hdiutil',
    ['create', '-volname', '弦予音乐', '-srcfolder', appPath, '-ov', '-format', 'UDZO', dmgPath],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );

  // .app 重命名为带架构段的名字，让 move-bundles.js 归档出
  // 弦予音乐v<版本>-Desktop-<架构>.app（与 DMG 命名规则一致）
  const renamedAppPath = path.join(
    path.dirname(appPath),
    `弦予音乐_${version}_${archToken}.app`
  );
  fs.rmSync(renamedAppPath, { recursive: true, force: true });
  fs.renameSync(appPath, renamedAppPath);
  handled++;
}

if (handled === 0) {
  console.log('sign-macos-app: 未发现 30 分钟内新生成的 macOS .app，跳过');
}
