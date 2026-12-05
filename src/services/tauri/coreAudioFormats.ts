// Core 三张静态音频格式表的前端读取层（XianYu-Music-Core music/utils，
// 命令 audio_format_lists：lossless_formats / lossy_formats /
// audio_extensions 单点并集）。模块导入时 fire-and-forget 预热一次；
// Core 不可用（低版本宿主/调用失败）时各 getter 返回 null，调用方保持
// TS 本地清单 fallback，行为不变。
import { fetchCoreAudioFormatLists, getCoreAudioFormatLists } from './coreMusicApi';

// 预热：Core 就绪后 getCoreAudioFormatLists 命中；失败静默（null → fallback）。
void fetchCoreAudioFormatLists();

export const coreLosslessFormats = (): readonly string[] | null =>
  getCoreAudioFormatLists()?.lossless ?? null;

export const coreLossyFormats = (): readonly string[] | null =>
  getCoreAudioFormatLists()?.lossy ?? null;

export const coreAudioExtensions = (): readonly string[] | null =>
  getCoreAudioFormatLists()?.audioExtensions ?? null;
