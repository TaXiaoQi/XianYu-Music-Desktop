import { computed, type Ref } from 'vue';
import type { LibraryScanProgress, Song } from '../types';
import type { useSongTableLibraryState } from '../features/library/useSongTableLibraryState';

interface UseSongTableHeroStateOptions {
  libraryState: ReturnType<typeof useSongTableLibraryState>;
  libSongs: Ref<Song[]>;
  scanProgress: Ref<LibraryScanProgress | null>;
  lastScanError: Ref<string | null>;
}

/** 空态与扫描英雄卡的文案与百分比（纯展示推导）。 */
export function useSongTableHeroState(options: UseSongTableHeroStateOptions) {
  const {
    libraryScanPercent: scanPercentRaw,
    libraryScanPhaseLabel: heroPhaseLabel,
    libraryScanFolderLabel: scanFolderHint,
    heroScanStatus: scanStatus,
    emptyStateMessage: emptyStateText,
    showLibraryOnboarding: needOnboarding,
  } = options.libraryState;
  const { libSongs, scanProgress, lastScanError } = options;

// ==================== 空态与扫描英雄卡的固定文案 ====================
const HERO_TITLE_INTERRUPTED = '\u8fd9\u6bb5\u97f3\u4e50\u4e4b\u65c5\u6682\u65f6\u88ab\u6253\u65ad\u4e86';
const HERO_TITLE_DONE = '\u4e07\u7c41\u4ff1\u5bc2\uff0c\u9759\u5f85\u4e50\u8d77\u3002';
const HERO_TITLE_NO_SONGS = '\u8fd9\u6b21\u6ca1\u6709\u53d1\u73b0\u53ef\u5bfc\u5165\u7684\u6b4c\u66f2';
const HERO_TITLE_PENDING = '\u5373\u5c06\u5f00\u59cb\u7f8e\u5999\u7684\u97f3\u4e50\u4e4b\u65c5...';
const HERO_NOTE_NO_SONGS = '\u672a\u53d1\u73b0\u6b4c\u66f2';
const HERO_NOTE_INTERRUPTED = '\u5bfc\u5165\u5df2\u4e2d\u65ad';
const HERO_DETAIL_DONE = '\u73b0\u5728\u53ef\u4ee5\u5f00\u59cb\u6d4f\u89c8\u3001\u641c\u7d22\u548c\u64ad\u653e';
const HERO_DETAIL_ERROR = '\u91cd\u65b0\u626b\u63cf\u540e\u4f1a\u7ee7\u7eed\u5efa\u7acb\u97f3\u4e50\u5e93';
const HERO_DETAIL_PREP = '\u6b63\u5728\u51c6\u5907\u5bfc\u5165';
const ONBOARDING_HINT = '\u97f3\u4e50\u5e93\u7a7a\u7a7a\u5982\u4e5f\uff0c\u5feb\u53bb\u6dfb\u52a0\u4f60\u7684\u672c\u5730\u97f3\u4e50\u5427';
const CHECKING_TITLE = '\u6b63\u5728\u68c0\u67e5\u4f60\u7684\u97f3\u4e50\u5e93...';
const CHECKING_DESC = '\u542f\u52a8\u540e\u4f1a\u5728\u540e\u53f0\u5feb\u901f\u6838\u5bf9\u76ee\u5f55\u53d8\u5316\uff0c\u4e0d\u4f1a\u6253\u65ad\u5f53\u524d\u6d4f\u89c8\u3002';
const SCAN_FAIL_TITLE = '\u6682\u65f6\u65e0\u6cd5\u8bfb\u53d6\u4f60\u7684\u97f3\u4e50\u5e93';
const SCAN_EMPTY_TITLE = '\u672a\u5728\u5f53\u524d\u97f3\u4e50\u5e93\u4e2d\u53d1\u73b0\u53ef\u5bfc\u5165\u97f3\u9891';
const SCAN_FAIL_DESC = '\u4f60\u53ef\u4ee5\u524d\u5f80\u8bbe\u7f6e\u4e2d\u7684\u97f3\u4e50\u5e93\u9875\u91cd\u65b0\u626b\u63cf\uff0c\u6216\u68c0\u67e5\u76ee\u5f55\u662f\u5426\u4ecd\u7136\u53ef\u8bbf\u95ee\u3002';
const SCAN_EMPTY_DESC = '\u53ef\u4ee5\u5c1d\u8bd5\u91cd\u65b0\u9009\u62e9\u6587\u4ef6\u5939\uff0c\u6216\u786e\u8ba4\u76ee\u5f55\u4e2d\u5305\u542b\u53d7\u652f\u6301\u7684\u97f3\u9891\u6587\u4ef6\u3002';
const LIB_COUNT_SUFFIX = '\u9996\u5df2\u5165\u5e93';

// 英雄卡文案与百分比
const heroTitle = computed(() => {
  if (scanStatus.value === 'error') {
    return HERO_TITLE_INTERRUPTED;
  }
  if (scanStatus.value === 'success') {
    return libSongs.value.length > 0 ? HERO_TITLE_DONE : HERO_TITLE_NO_SONGS;
  }
  return HERO_TITLE_PENDING;
});

const heroPercent = computed(() => {
  if (scanStatus.value === 'success') {
    return 100;
  }
  return Math.round(scanPercentRaw.value);
});

const heroPercentLabel = computed(() => `${heroPercent.value}%`);

const heroNote = computed(() => {
  const progress = scanProgress.value;
  if (progress && progress.total > 0) {
    return `${progress.current} / ${progress.total}`;
  }
  if (scanStatus.value === 'success') {
    return libSongs.value.length > 0 ? `${libSongs.value.length} ${LIB_COUNT_SUFFIX}` : HERO_NOTE_NO_SONGS;
  }
  if (scanStatus.value === 'error') {
    return HERO_NOTE_INTERRUPTED;
  }
  return heroPhaseLabel.value;
});

const heroDetail = computed(() => {
  const progress = scanProgress.value;
  if (progress && progress.total > 0) {
    const folderPath = progress.folder_path?.trim();
    return folderPath || heroPhaseLabel.value;
  }
  if (scanStatus.value === 'success') {
    return HERO_DETAIL_DONE;
  }
  if (scanStatus.value === 'error') {
    return HERO_DETAIL_ERROR;
  }
  return scanFolderHint.value || HERO_DETAIL_PREP;
});

// 空态文案
const emptyHint = computed(() =>
  needOnboarding.value ? ONBOARDING_HINT : emptyStateText.value);
const checkingTitle = CHECKING_TITLE;
const checkingDesc = CHECKING_DESC;
const emptyScanTitle = computed(() =>
  lastScanError.value ? SCAN_FAIL_TITLE : SCAN_EMPTY_TITLE);
const emptyScanDesc = computed(() =>
  lastScanError.value ? SCAN_FAIL_DESC : SCAN_EMPTY_DESC);

  return {
    heroTitle,
    heroPercent,
    heroPercentLabel,
    heroNote,
    heroDetail,
    emptyHint,
    checkingTitle,
    checkingDesc,
    emptyScanTitle,
    emptyScanDesc,
  };
}
