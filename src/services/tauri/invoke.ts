// 前端 → Rust 后端命令调用的统一收口层。
// 命令名与「入参 / 返回值」形状统一登记在 contracts.ts 的命令映射表里，
// 本模块不做任何业务加工，只负责把调用原样递交给 Tauri IPC。
//
// 错误契约：后端 Err 分支序列化为 `{ code, message, detail? }` 对象
// （见 src-tauri/core/src/error.rs 的 CommandError）。历史遗留的
// `Result<T, String>` 命令仍会 reject 纯字符串，这里统一归一化为
// `CommandError` 对象：字符串 → code='internal'；未知形态 → 也归 internal。
import { invoke as callRust } from '@tauri-apps/api/core';

import type { TauriCommandMap as CommandContract } from './contracts';

type Command = keyof CommandContract;
type CommandInput<C extends Command> = CommandContract[C]['payload'];
type CommandOutput<C extends Command> = CommandContract[C]['response'];

/** TS 侧统一命令错误形态（与 Rust CommandError 序列化结果对齐）。 */
export interface CommandError {
  /** 机器可读错误码（camelCase 字符串，如 internal / io / notFound）。 */
  code: string;
  /** 人类可读信息（中文文案）。 */
  message: string;
  /** 可选补充细节。 */
  detail?: string;
}

/** 判断一个 unknown 值是否已是 { code, message } 对象形态。 */
function isCommandErrorLike(value: unknown): value is CommandError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { message?: unknown }).message === 'string'
  );
}

/**
 * 把 IPC rejection 归一化为统一错误对象：
 * - 后端对象（CommandError）：原样取 code / message / detail；
 * - 后端字符串（遗留 Result<T, String>）：code='internal'；
 * - Error 实例 / 其它未知形态：取 message（或 String 化），code='internal'。
 */
export function normalizeCommandError(raw: unknown): CommandError {
  if (isCommandErrorLike(raw)) {
    return {
      code: typeof (raw as { code?: unknown }).code === 'string' ? raw.code : 'internal',
      message: raw.message,
      detail:
        typeof (raw as { detail?: unknown }).detail === 'string' ? raw.detail : undefined,
    };
  }
  if (typeof raw === 'string') {
    return { code: 'internal', message: raw };
  }
  if (raw instanceof Error) {
    return { code: 'internal', message: raw.message };
  }
  return { code: 'internal', message: String(raw) };
}

/**
 * 提取任意抛出值的可读文本。注意：tauriInvoke reject 的是 CommandError
 * 对象而非 Error 实例，`String(e)` 会得到 "[object Object]"——日志/UI
 * 展示错误信息一律走本函数，不要用 `String(e)`。
 */
export function errorText(e: unknown): string {
  const ce = normalizeCommandError(e);
  return ce.code === 'internal' ? ce.message : `${ce.message}（code=${ce.code}）`;
}

/**
 * 发起一次类型安全的后端命令调用。
 *
 * 失败时 reject 的始终是归一化后的 {@link CommandError} 对象——
 * 调用方拿 `err.message` 的既有路径保持可用。
 *
 * @param command 命令名，必须已登记在命令映射表中
 * @param payload 命令入参；无参命令可整体省略
 */
export function tauriInvoke<C extends Command>(
  command: C,
  payload?: CommandInput<C>,
): Promise<CommandOutput<C>> {
  // IPC 层只接受 Record 形态的参数表；undefined 即无参命令。
  const args = payload as Record<string, unknown> | undefined;

  return callRust<CommandOutput<C>>(command, args).catch((raw: unknown) => {
    throw normalizeCommandError(raw);
  });
}
