import type { AudioSettings } from '../../types';
import { ALL_QUALITY_KEYS } from '../../types';
import { asRawRecord } from '../../services/domain/pluginRawData';
import {
  chooseBoolean,
  clampCrossfadeSeconds,
  clampFadeDuration,
  pickOption,
  pickString,
  resolveMvQuality,
  roundPositive,
  withFallback,
  type OptionalFields,
} from './settingsPrimitives';

type LegacyVolumeBalanceSettingsPatch = OptionalFields<AudioSettings['volumeBalance']> & { targetLufs?: number };

type AudioBalancePatch = LegacyVolumeBalanceSettingsPatch | boolean;

export type AudioSettingsPatch = OptionalFields<Omit<AudioSettings, 'volumeBalance'>> & { volumeBalance?: AudioBalancePatch };

const OUTPUT_MODE_OPTIONS: readonly AudioSettings['outputMode'][] = ['wasapiExclusive', 'shared'];
const ONLINE_FAILURE_OPTIONS: readonly AudioSettings['onlineFailureBehavior'][] = ['stop', 'autoswitch', 'skip'];
const ONLINE_QUALITY_FALLBACK_OPTIONS: readonly AudioSettings['onlineQualityFallbackBehavior'][] = ['higher', 'pause', 'lower'];

const LEGACY_TARGET_LUFS_DB = -18;
const NEUTRAL_EQ_GAINS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const resolveVolumeBalance = (
  current: AudioSettings['volumeBalance'] | undefined,
  incoming: AudioSettingsPatch['volumeBalance'],
): AudioSettings['volumeBalance'] => {
  const state = {
    enabled: current?.enabled ?? false,
    gainOffsetDb: current?.gainOffsetDb ?? 0,
    preventClipping: current?.preventClipping ?? true,
  };
  if (typeof incoming === 'boolean') {
    return { ...state, enabled: incoming };
  }
  if (!incoming || typeof incoming !== 'object') {
    return state;
  }
  const legacyOffset = incoming.targetLufs !== undefined
    ? incoming.targetLufs - LEGACY_TARGET_LUFS_DB
    : state.gainOffsetDb;
  return {
    enabled: incoming.enabled ?? state.enabled,
    gainOffsetDb: incoming.gainOffsetDb ?? legacyOffset,
    preventClipping: incoming.preventClipping ?? state.preventClipping,
  };
};

const resolveEqualizer = (
  current: AudioSettings['equalizer'] | undefined,
  incoming: AudioSettingsPatch['equalizer'],
): AudioSettings['equalizer'] => {
  const state: AudioSettings['equalizer'] = {
    enabled: current?.enabled ?? false,
    preamp: current?.preamp ?? 0.0,
    gains: current?.gains ?? [...NEUTRAL_EQ_GAINS],
    currentPresetId: current?.currentPresetId ?? null,
  };
  if (!incoming || typeof incoming !== 'object') {
    return state;
  }
  if (incoming.gains) {
    state.gains = [...incoming.gains];
  }
  if ('currentPresetId' in incoming) {
    state.currentPresetId = incoming.currentPresetId ?? null;
  }
  return {
    enabled: incoming.enabled ?? state.enabled,
    preamp: incoming.preamp ?? state.preamp,
    gains: state.gains,
    currentPresetId: state.currentPresetId,
  };
};

const resolveOnlineFailureBehavior = (
  current: AudioSettings,
  incoming: AudioSettingsPatch['onlineFailureBehavior'],
): AudioSettings['onlineFailureBehavior'] => {
  if (ONLINE_FAILURE_OPTIONS.includes(incoming as AudioSettings['onlineFailureBehavior'])) {
    return incoming as AudioSettings['onlineFailureBehavior'];
  }
  const legacyAutoSwitch = asRawRecord(current)?.autoSwitchSourceOnFailure;
  return legacyAutoSwitch === true ? 'autoswitch' : current.onlineFailureBehavior ?? 'stop';
};

export const mergeAudioSettings = (base: AudioSettings, patch: AudioSettingsPatch): AudioSettings => {
  const balance = resolveVolumeBalance(base.volumeBalance, patch.volumeBalance);
  const equalizer = resolveEqualizer(base.equalizer, patch.equalizer);

  return {
    ...base,
    outputMode: pickOption(patch.outputMode, base.outputMode ?? 'shared', OUTPUT_MODE_OPTIONS),
    outputBitPerfect: chooseBoolean(patch.outputBitPerfect, base.outputBitPerfect ?? false),
    dsdNativePassthrough: chooseBoolean(patch.dsdNativePassthrough, base.dsdNativePassthrough ?? true),
    volumeBalance: balance,
    equalizer,
    showEqualizerInFooter: withFallback(patch.showEqualizerInFooter, base.showEqualizerInFooter ?? true),
    onlineDefaultQuality: pickOption(patch.onlineDefaultQuality, base.onlineDefaultQuality ?? '320k', ALL_QUALITY_KEYS),
    showRealQualitySizes: chooseBoolean(patch.showRealQualitySizes, base.showRealQualitySizes ?? false),
    onlineFailureBehavior: resolveOnlineFailureBehavior(base, patch.onlineFailureBehavior),
    onlineQualityFallbackBehavior: pickOption(
      patch.onlineQualityFallbackBehavior,
      base.onlineQualityFallbackBehavior ?? 'lower',
      ONLINE_QUALITY_FALLBACK_OPTIONS,
    ),
    streamCacheSizeMB: roundPositive(patch.streamCacheSizeMB, base.streamCacheSizeMB ?? 512),
    streamCacheDir: pickString(patch.streamCacheDir, base.streamCacheDir ?? ''),
    fadeInOutEnabled: chooseBoolean(patch.fadeInOutEnabled, base.fadeInOutEnabled ?? false),
    fadeInOutDurationMs: clampFadeDuration(patch.fadeInOutDurationMs, base.fadeInOutDurationMs ?? 1000),
    gaplessEnabled: chooseBoolean(patch.gaplessEnabled, base.gaplessEnabled ?? true),
    crossfadeEnabled: chooseBoolean(patch.crossfadeEnabled, base.crossfadeEnabled ?? false),
    crossfadeSeconds: clampCrossfadeSeconds(patch.crossfadeSeconds, base.crossfadeSeconds ?? 5),
    skipSilenceEnabled: chooseBoolean(patch.skipSilenceEnabled, base.skipSilenceEnabled ?? false),
    autoPlayOnLaunch: chooseBoolean(patch.autoPlayOnLaunch, base.autoPlayOnLaunch ?? false),
    mvDefaultQuality: resolveMvQuality(patch.mvDefaultQuality, base.mvDefaultQuality),
  };
};
