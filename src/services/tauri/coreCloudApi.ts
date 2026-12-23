// 云盘通用纯工具（文件名拆分 / 缓存关键词过滤）Core 命令封装。
import { tauriInvoke } from './invoke';

export function parseCloudFileNameViaCore(
  raw: string,
): Promise<{ title: string; artist: string | null }> {
  return tauriInvoke('parse_cloud_file_name_core', { raw });
}

export function filterCachedAudioViaCore<T>(files: T[], keyword: string): Promise<T[]> {
  return (tauriInvoke('cloud_filter_cached_audio_core', {
    filesJson: JSON.stringify(files),
    keyword,
  }) as Promise<string>).then((json) => JSON.parse(json) as T[]);
}
