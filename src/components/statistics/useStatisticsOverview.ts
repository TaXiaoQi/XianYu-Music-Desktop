import { computed, type ComputedRef, type Ref } from 'vue';
import { normalizePath } from '../../utils/path';
import { recentDayOfMonth } from './statsCharts';
import type { Song } from '../../types';
import type { I18nKey } from '../../features/i18n';

type LibraryStats = {
  total_songs: number;
  lossless_count: number;
  hires_count: number;
};

type BehaviorStats = {
  recent_activity?: number[];
  hour_distribution?: number[];
  top_songs?: Array<{ song_path: string; play_count: number }>;
  top_artists?: Array<{ artist: string; play_count: number }>;
  top_albums?: Array<{ album: string; play_count: number }>;
};

const ACCENT = '#EC4141';
const HIRES_COLOR = '#F0A020';
const OTHER_COLOR = '#9CA3AF';

interface UseStatisticsOverviewOptions {
  stats: Ref<LibraryStats | null>;
  behaviorStats: Ref<BehaviorStats | null>;
  canonicalSongs: ComputedRef<Song[]>;
  t: (key: I18nKey) => string;
  /** 扁平档文案表（TEXT）里的未知歌曲/歌手/已删除兜底文案 */
  unknownSong: () => string;
  unknownArtist: () => string;
  deletedSong: () => string;
}

/**
 * 统计页的指标与图表数据推导：无损占比、常听歌曲、趋势/时段分布、Top 榜与曲库构成。
 */
export function useStatisticsOverview(options: UseStatisticsOverviewOptions) {
  const { stats, behaviorStats, canonicalSongs, t, unknownSong, unknownArtist, deletedSong } = options;

  // —— 概览 ——
  const losslessRatio = computed(() => {
    const current = stats.value;
    if (!current || current.total_songs <= 0) return 0;
    return Math.round((current.lossless_count / current.total_songs) * 100);
  });

  // —— 扁平档「常听歌曲」：取播放次数最高的一首，逐字取自 58c03b25^（= 04cacc5c）——
  const longestPlayed = computed(() => {
    const top = behaviorStats.value?.top_songs?.[0];
    if (!top) {
      return null;
    }

    const normalizedPath = normalizePath(top.song_path);
    const song = canonicalSongs.value.find(item => normalizePath(item.path) === normalizedPath);

    if (song) {
      return {
        title: song.title || song.name || unknownSong(),
        artist: song.artist || unknownArtist(),
        playCount: top.play_count,
      };
    }

    const fileName = top.song_path.split(/[/\\]/).pop() || deletedSong();
    return {
      title: fileName,
      artist: unknownArtist(),
      playCount: top.play_count,
    };
  });

  // —— 趋势（近 7 天，单位：秒）——
  const trendValues = computed(() => behaviorStats.value?.recent_activity ?? []);
  const trendLabels = computed(() => recentDayOfMonth(trendValues.value.length || 7).map(String));
  const trendTotal = computed(() => trendValues.value.reduce((sum, value) => (
    sum + (Number.isFinite(value) && value > 0 ? value : 0)
  ), 0));

  // —— 时段分布（24 小时，单位：播放次数）——
  const hourValues = computed(() => behaviorStats.value?.hour_distribution ?? []);

  // —— Top 榜（各取前 5，条长表达占比，数值用播放次数）——
  function resolveSongLabel(songPath: string): { title: string; artist: string } {
    const normalized = normalizePath(songPath);
    const song = canonicalSongs.value.find(item => normalizePath(item.path) === normalized);
    if (song) {
      return {
        title: song.title || song.name || t('stats.unknownSong'),
        artist: song.artist || t('stats.unknownArtist'),
      };
    }
    const fileName = songPath.split(/[/\\]/).pop() || t('stats.deletedSong');
    return { title: fileName, artist: t('stats.unknownArtist') };
  }

  const topSongs = computed(() => (behaviorStats.value?.top_songs ?? []).slice(0, 5).map(song => {
    const resolved = resolveSongLabel(song.song_path);
    return { label: resolved.title, sublabel: resolved.artist, value: song.play_count };
  }));

  const topArtists = computed(() => (behaviorStats.value?.top_artists ?? []).slice(0, 5).map(artist => ({
    label: artist.artist || t('stats.unknownArtist'),
    value: artist.play_count,
  })));

  const topAlbums = computed(() => (behaviorStats.value?.top_albums ?? []).slice(0, 5).map(album => ({
    label: album.album || '—',
    value: album.play_count,
  })));

  // —— 曲库构成（无损 / 高解析 / 其它）——
  const compositionSegments = computed(() => {
    const current = stats.value;
    const lossless = current?.lossless_count ?? 0;
    const hires = current?.hires_count ?? 0;
    const total = current?.total_songs ?? 0;
    const other = Math.max(total - lossless - hires, 0);
    return [
      { label: t('stats.compLossless'), value: lossless, color: ACCENT },
      { label: t('stats.compHires'), value: hires, color: HIRES_COLOR },
      { label: t('stats.compOther'), value: other, color: OTHER_COLOR },
    ];
  });
  const compositionTotal = computed(() => stats.value?.total_songs ?? 0);

  return {
    losslessRatio,
    longestPlayed,
    trendValues,
    trendLabels,
    trendTotal,
    hourValues,
    topSongs,
    topArtists,
    topAlbums,
    compositionSegments,
    compositionTotal,
  };
}
