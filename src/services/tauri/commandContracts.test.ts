import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = process.cwd();

const read = (relative: string) =>
  readFileSync(resolve(PROJECT_ROOT, relative), 'utf8');

function extractRegisteredCommands(source: string): Set<string> {
  // 以行首 `]` 作为块结尾（块内 #[cfg(...)] 含 `]`，不能按首个 `]` 截断），
  // 并剔除 cfg 属性行（避免 cfg/target_os/macos 被误认成命令名）
  const block = source.match(/generate_handler!\s*\[([\s\S]*?)\n\s*\]/);
  if (!block) return new Set();
  const content = block[1].replace(/^\s*#\[[^\]]*\]\s*$/gm, '');
  // 注册项支持「模块路径::命令名」与裸命令名两种写法，统一取叶子段
  const entries = content.match(/\b[a-z_][a-z0-9_]*(?:::[a-z_][a-z0-9_]*)*\b/g) ?? [];
  return new Set(entries.map((entry) => entry.split("::").pop() ?? entry));
}

function extractAllowedCommands(source: string): Set<string> {
  const blocks = source.split('[[permission]]');
  for (const block of blocks) {
    if (!/identifier\s*=\s*"allow-app-commands"/.test(block)) continue;
    const section = block.match(/commands\.allow\s*=\s*\[([\s\S]*?)\]/);
    if (!section) return new Set();
    const names = section[1].match(/"([^"]+)"/g) ?? [];
    return new Set(names.map((entry) => entry.slice(1, -1)));
  }
  return new Set();
}

function extractContractCommands(source: string): Set<string> {
  const head = source.indexOf('interface TauriCommandMap {');
  if (head === -1) return new Set();
  // 剥离注释后再扫描键名：注释里的 `plugins::resolve_plan` 之类会被 `word:` 规则误认成命令名
  // （`(^|[^:])` 守卫避免误伤字符串里的 `https://`）
  const stripped = source
    .slice(head)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const open = stripped.indexOf('{');
  const commands = new Set<string>();
  let depth = 0;
  for (let i = open; i < stripped.length; i += 1) {
    const char = stripped[i];
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) break;
    } else if (depth === 1 && /[A-Za-z_]/.test(char)) {
      let end = i;
      while (end < stripped.length && /[A-Za-z0-9_]/.test(stripped[end])) end += 1;
      const word = stripped.slice(i, end);
      let cursor = end;
      while (cursor < stripped.length && /\s/.test(stripped[cursor])) cursor += 1;
      if (stripped[cursor] === ':') commands.add(word);
      i = end - 1;
    }
  }
  return commands;
}

const sortList = (set: Set<string>): string[] => [...set].sort();

const DIFFER =
  '注册集 ↔ ACL 允许集 ↔ 前端契约集三者不一致，见上方 diff（英文为命令名，非文案）';

describe('Tauri 命令契约一致性', () => {
  const registered = extractRegisteredCommands(read('src-tauri/src/lib.rs'));
  const allowed = extractAllowedCommands(
    read('src-tauri/permissions/app-commands.toml'),
  );
  const contracted = extractContractCommands(
    read('src/services/tauri/contractsCommands.ts'),
  );

  it('lib.rs 注册的命令 == ACL 允许的命令（新增命令必须三处同步）', () => {
    const notAllowed = [...registered].filter((name) => !allowed.has(name));
    const notRegistered = [...allowed].filter((name) => !registered.has(name));
    expect({ notAllowed, notRegistered, diff: notAllowed.length + notRegistered.length }, DIFFER).toEqual(
      { notAllowed: [], notRegistered: [], diff: 0 },
    );
  });

  it('契约集是注册集与允许集的子集（前端只能调用真实存在且被允许的命令）', () => {
    const missingInLib = [...contracted].filter((name) => !registered.has(name));
    const missingInAcl = [...contracted].filter((name) => !allowed.has(name));
    expect({ missingInLib, missingInAcl, diff: missingInLib.length + missingInAcl.length }, DIFFER).toEqual(
      { missingInLib: [], missingInAcl: [], diff: 0 },
    );
  });

  it('登记命令都应具备类型契约（缺失项仅提示，便于收敛死接口）', () => {
    const withoutContract = sortList(
      new Set([...registered].filter((name) => !contracted.has(name))),
    );
    if (withoutContract.length > 0) {
      console.info('[无契约命令，请确认是否有前端调用并补契约]:', withoutContract.join(', '));
    }
  });
});