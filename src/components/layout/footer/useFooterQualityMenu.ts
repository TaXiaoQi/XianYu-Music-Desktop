import { computed, ref, watch, type Ref } from 'vue';

import { useBilibiliVideoBackground } from '../../../composables/useBilibiliVideoBackground';
import { errorMessageText } from '../../../utils/errorMessage';
import type { QualityKey, Song } from '../../../types';
import type { PlaySong } from '../../../features/playback/playerPlaybackTypes';
import {
  ALL_QUALITY_OPTIONS,
  compactFileSize,
  getAudioExtLabel,
  localQualityLabel,
  qualityAbbr,
} from './footerQuality';

interface FooterQualityMenuDeps {
  currentSong: Ref<Song | null>;
  currentTime: Ref<number>;
  currentPlayingQuality: Ref<QualityKey | null>;
  sessionQualityOverride: Ref<QualityKey | null>;
  setSessionQualityOverride: (quality: QualityKey | null) => void;
  getDefaultOnlineQuality: () => QualityKey | undefined;
  getShowRealQualitySizes: () => boolean;
  getMvActive: () => boolean;
  footerAvailableQualityKeys: Ref<QualityKey[] | null>;
  footerQualityUrls: Ref<Partial<Record<QualityKey, string>>>;
  footerQualitySizes: Ref<Partial<Record<QualityKey, number>>>;
  isFooterQualityInfoProbing: Ref<boolean>;
  ensureFooterQualityInfo: () => Promise<void>;
  closeDownloadQualityMenu: () => void;
  playSong: PlaySong;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

/**
 * 底栏音质菜单：MV 画质/在线音质选项、后缀补充说明、按钮文案与切档重播。
 */
export const useFooterQualityMenu = (deps: FooterQualityMenuDeps) => {
  const videoBackground = useBilibiliVideoBackground();

  watch(
    () => deps.currentSong.value?.cue_source_path || deps.currentSong.value?.path,
    () => {
      // 真实体积探测关闭时切歌零预热：起播仅解析当前档，打开菜单再按需补
      if (!deps.getShowRealQualitySizes()) return;
      void deps.ensureFooterQualityInfo();
    },
    { immediate: true },
  );

  const QUALITY_OPTIONS = computed<Array<{ label: string; value: string; description: string }>>(() => {
    if (deps.getMvActive()) {
      return videoBackground.availableQualities.value.map(quality => ({
        label: quality.label || quality.key,
        value: quality.key,
        description: '',
      }));
    }
    if (deps.footerAvailableQualityKeys.value !== null) {
      return ALL_QUALITY_OPTIONS.filter(opt => deps.footerAvailableQualityKeys.value!.includes(opt.value));
    }
    return [];
  });

  const footerQualityExtraText = (key: string) => {
    if (deps.getMvActive()) {
      const quality = videoBackground.availableQualities.value.find(item => item.key === key);
      if (!quality) return '';
      const parts: string[] = [];
      if (quality.height) parts.push(`${quality.height}P`);
      if (quality.bitrate) parts.push(`${Math.round(quality.bitrate / 1000)}kbps`);
      if (typeof quality.size === 'number' && quality.size > 0) {
        const mb = quality.size / 1024 / 1024;
        parts.push(`${mb >= 1024 ? `${(mb / 1024).toFixed(1)}GB` : `${mb.toFixed(1)}MB`}`);
      }
      return parts.join(' · ');
    }
    const url = deps.footerQualityUrls.value[key as QualityKey];
    const size = deps.footerQualitySizes.value[key as QualityKey];
    const ext = getAudioExtLabel(key as QualityKey, url);
    if (typeof size === 'number' && size > 0) {
      return `${ext} · ${compactFileSize(size)}`;
    }
    // 对齐移动端：探测不到体积就不显示后缀，不展示「未知体积」
    if (deps.isFooterQualityInfoProbing.value) return `${ext} · 探测中`;
    return ext;
  };

  const selectedQualityKey = computed<QualityKey>(
    () => deps.sessionQualityOverride.value
      ?? deps.getDefaultOnlineQuality()
      ?? '320k',
  );

  const isQualitySelectableSong = computed(() => {
    const path = deps.currentSong.value?.path ?? '';
    return path.startsWith('lx://') || path.startsWith('plugin://');
  });

  const qualityButtonLabel = computed(() => {
    if (deps.getMvActive()) return videoBackground.activeQuality.value || '画质';
    if (isQualitySelectableSong.value) {
      return qualityAbbr(deps.currentPlayingQuality.value ?? selectedQualityKey.value);
    }
    return localQualityLabel(deps.currentSong.value);
  });

  const activeQualityKey = computed<string>(
    () => deps.getMvActive()
      ? videoBackground.activeQuality.value
      : (deps.currentPlayingQuality.value ?? selectedQualityKey.value),
  );

  const showQualityMenu = ref(false);
  const qualityButtonRef = ref<HTMLElement | null>(null);
  const qualityMenuRef = ref<HTMLElement | null>(null);

  const toggleQualityMenu = (e: MouseEvent) => {
    if (!deps.getMvActive() && !isQualitySelectableSong.value) return;
    e.stopPropagation();
    deps.closeDownloadQualityMenu();
    showQualityMenu.value = !showQualityMenu.value;
    if (showQualityMenu.value && !deps.getMvActive()) {
      void deps.ensureFooterQualityInfo();
    }
  };

  const selectQuality = async (qualityKey: string) => {
    if (deps.getMvActive()) {
      showQualityMenu.value = false;
      try {
        await videoBackground.setQuality(qualityKey);
      } catch (e: unknown) {
        const message = errorMessageText(e);
        console.warn('[MV] 画质切换失败:', message);
        deps.showToast(message || '画质切换失败', 'error');
      }
      return;
    }
    const prev = selectedQualityKey.value;
    deps.setSessionQualityOverride(qualityKey as QualityKey);
    showQualityMenu.value = false;

    if (qualityKey !== prev && isQualitySelectableSong.value && deps.currentSong.value) {
      await deps.playSong(deps.currentSong.value, {
        startTime: deps.currentTime.value,
        preserveQueue: true,
        continueStatisticsSession: true,
      });
    }
  };

  return {
    QUALITY_OPTIONS,
    footerQualityExtraText,
    selectedQualityKey,
    isQualitySelectableSong,
    qualityButtonLabel,
    activeQualityKey,
    showQualityMenu,
    qualityButtonRef,
    qualityMenuRef,
    toggleQualityMenu,
    selectQuality,
  };
};
