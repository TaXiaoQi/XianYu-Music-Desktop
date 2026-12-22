// 歌词播放器预加载端口（依赖倒置）：features/playback 不能直接动态 import 组件层 Vue 组件，
// 由装配层（main.ts）注册 components/player/amlLyricPlayerLoader 的真实预加载实现。
type LyricsPlayerPreloader = () => Promise<unknown>;
let preloader: LyricsPlayerPreloader = () => Promise.resolve();
export function registerLyricsPlayerPreloader(next: LyricsPlayerPreloader): void {
  preloader = next;
}
export function preloadLyricsPlayer(): Promise<unknown> {
  try {
    return preloader();
  } catch {
    return Promise.resolve();
  }
}
