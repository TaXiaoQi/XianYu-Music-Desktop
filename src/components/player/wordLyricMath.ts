/**
 * 逐字歌词渲染的纯判定/动画数学：与 DOM 无关，供 WordLyricPlayerCore 与单测复用。
 */
import type { AmlPlayerLine, AmlPlayerWord } from '../../composables/lyrics';

/** 视作「一整块东亚文字」的判定：汉字 / 假名连续串（含假名长音符 U+30FC，其 script 属 Common）。 */
const CJK_TEXT_PATTERN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC]+$/u;

/**
 * 强调辉光的词级判定：东亚词唱够 200ms 即可强调（逐字语言常见），
 * 拉丁词需要 ≥1s 且长度在 2~7 个字符之间。
 */
export function isEmphasizedWord(word: { word: string; startTime: number; endTime: number }): boolean {
  const text = word.word.trim();
  if (!text) return false;
  const duration = word.endTime - word.startTime;
  if (CJK_TEXT_PATTERN.test(text)) return duration >= 200;
  return duration >= 1000 && text.length > 1 && text.length <= 7;
}

/** 单词演唱进度：0 = 未唱，1 = 唱毕；时长非法时按时间前后给 0/1。 */
export function wordProgress(word: AmlPlayerWord, timeMs: number): number {
  const duration = word.endTime - word.startTime;
  if (duration <= 0) return timeMs >= word.endTime ? 1 : 0;
  return Math.min(1, Math.max(0, (timeMs - word.startTime) / duration));
}

/** 活动行集合：非 BG 行命中 [start,end)，并连带其后紧邻的 BG 行。 */
export function findActiveLineIndices(lines: AmlPlayerLine[], timeMs: number): number[] {
  const actives: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.isBG) continue;
    if (line.startTime <= timeMs && line.endTime > timeMs) {
      actives.push(i);
      if (lines[i + 1]?.isBG) actives.push(i + 1);
    }
  }
  return actives;
}

export interface LyricInterludeWindow {
  startMs: number;
  endMs: number;
  /** 间奏前的锚定行；起播预滚场景为 -1（呼吸点显示在首行之前）。 */
  anchorIndex: number;
  durationMs: number;
}

/**
 * 间奏窗口：仅在无活动行时成立。优先取「已唱完行 → 下一行」的空隙；
 * 首行尚未起唱时取「当前时间 → 首行前 250ms」的预滚窗口。
 */
export function findInterludeWindow(lines: AmlPlayerLine[], timeMs: number): LyricInterludeWindow | null {
  if (lines.length === 0) return null;

  let startedIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.startTime <= timeMs) startedIndex = i;
    else break;
  }

  if (startedIndex < 0) {
    const first = lines[0]!;
    if (first.startTime <= timeMs + 20) return null;
    const endMs = Math.max(timeMs, first.startTime - 250);
    return { startMs: timeMs, endMs, anchorIndex: -1, durationMs: endMs - timeMs };
  }

  const current = lines[startedIndex]!;
  const next = lines[startedIndex + 1];
  if (!next || next.startTime <= timeMs || current.endTime > timeMs) return null;
  const startMs = Math.max(current.endTime, timeMs);
  return { startMs, endMs: next.startTime, anchorIndex: startedIndex, durationMs: next.startTime - startMs };
}

export interface SpringState {
  position: number;
  velocity: number;
}

/** 半隐式欧拉弹簧积分；单帧时长截断到 64ms，避免切后台回来后爆散。 */
export function stepSpring(
  state: SpringState,
  target: number,
  deltaMs: number,
  stiffness: number,
  damping: number,
): void {
  const dt = Math.min(Math.max(deltaMs, 0), 64) / 1000;
  if (dt <= 0) return;
  const acceleration = -stiffness * (state.position - target) - damping * state.velocity;
  state.velocity += acceleration * dt;
  state.position += state.velocity * dt;
}
