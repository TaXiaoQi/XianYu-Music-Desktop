import type { AlbumDetailSortMode, LocalSortMode, PlaylistSortMode } from '../../services/storage/playerStorage';
import type { Song } from '../../types';
import { getSongTitleLabel } from './playerLibraryViewShared';

type TextRule = (song: Song | undefined) => string;

// 文本排序键的取值与空值兜底；比较统一走 zh-CN localeCompare。
const TEXT_RULES: Record<string, TextRule> = {
  title: song => (song?.title || song?.name || ''),
  artist: song => (song?.artist || ''),
  name: song => (song?.name || ''),
};

type NumericField = 'added_at' | 'file_modified_at';

const NUMERIC_RULES: Record<string, { field: NumericField; ascending: boolean }> = {
  added_at: { field: 'added_at', ascending: false },
  added_at_asc: { field: 'added_at', ascending: true },
  file_modified_at: { field: 'file_modified_at', ascending: false },
  file_modified_at_asc: { field: 'file_modified_at', ascending: true },
};

// 复用 Collator 实例，避免比较器中 localeCompare('zh-CN') 每次做 Collator 解析。
const ZH_COLLATOR = new Intl.Collator('zh-CN');

const parseSortIndexValue = (value?: string): number | null => {
  const digits = value?.trim().match(/\d+/);
  if (!digits) return null;
  const parsed = Number.parseInt(digits[0], 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const compareNullableIntegers = (left: number | null, right: number | null): number => {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
};

// 按排序键重排路径副本；未识别的模式原样返回。
export const orderPathsBySortMode = (
  paths: string[],
  mode: LocalSortMode | PlaylistSortMode,
  songsById: Map<string, Song>,
): string[] => {
  const textRule = TEXT_RULES[mode];
  if (textRule) {
    // 装饰排序：每条路径只做 1 次 Map 查找与键提取，比较器只比较预计算键。
    const decorated = paths.map(path => ({
      path,
      key: textRule(songsById.get(path)),
    }));
    decorated.sort((left, right) => ZH_COLLATOR.compare(left.key, right.key));
    return decorated.map(entry => entry.path);
  }

  const numericRule = NUMERIC_RULES[mode];
  if (numericRule) {
    const decorated = paths.map(path => ({
      path,
      value: songsById.get(path)?.[numericRule.field] || 0,
    }));
    decorated.sort((left, right) =>
      numericRule.ascending
        ? left.value - right.value
        : right.value - left.value,
    );
    return decorated.map(entry => entry.path);
  }

  return [...paths];
};

// 专辑详情视图：曲目号优先（可反转），其余模式委托通用排序。
export const orderPathsByAlbumDetailMode = (
  paths: string[],
  mode: AlbumDetailSortMode,
  songsById: Map<string, Song>,
): string[] => {
  if (mode === 'track_number' || mode === 'track_number_desc') {
    const direction = mode === 'track_number_desc' ? -1 : 1;
    const decorated = paths.map(path => {
      const entry = songsById.get(path);
      return {
        path,
        disc: parseSortIndexValue(entry?.disc_number),
        track: parseSortIndexValue(entry?.track_number),
        title: entry ? getSongTitleLabel(entry) : '',
      };
    });
    decorated.sort((left, right) => direction * (
      compareNullableIntegers(left.disc, right.disc)
      || compareNullableIntegers(left.track, right.track)
      || ZH_COLLATOR.compare(left.title, right.title)
      || ZH_COLLATOR.compare(left.path, right.path)
    ));
    return decorated.map(entry => entry.path);
  }

  return orderPathsBySortMode(paths, mode as LocalSortMode, songsById);
};
