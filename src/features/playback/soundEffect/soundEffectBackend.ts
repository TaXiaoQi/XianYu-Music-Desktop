import { watch, watchEffect } from "vue";
import { playbackApi } from "../../../services/tauri/playbackApi";
import type {
    SoundEffectSettings,
    ReverbKind,
    SpatialMode,
} from "../../../services/tauri/contracts";
import type { SoundEffectState } from "./soundEffectState";

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const EQ_FREQ_LABELS = [
    "31",
    "62",
    "125",
    "250",
    "500",
    "1k",
    "2k",
    "4k",
    "8k",
    "16k",
] as const;

/**
 * 音效参数组装与 Rust 后端同步：
 * - buildSoundEffectSettings：将 store 状态映射成后端 SoundEffectSettings
 * - watchEffect 防抖同步 + 关键字段即时同步
 * - 10 段 EQ 防抖同步
 * - syncEffectsToBackend：手动立即同步
 */
export function createSoundEffectBackend(state: SoundEffectState) {
    const {
        eqBands,
        activeConvolution,
        originalGain,
        envGain,
        activeAlgoReverb,
        pitchShift,
        playbackRate,
        preservesPitch,
        enable3DSurround,
        surroundIntensity,
        surround3DRotation,
        soundDistance,
        enable8D,
        rotationSpeed8D,
        virtualDistance8D,
        enable36D,
        rotationSpeed36D,
        virtualDistance36D,
        enableVirtualSurround,
        virtualSurroundMode,
        virtualSurroundSpread,
        vocalRemoval,
        vibratoEnabled,
        vibratoRate,
        vibratoDepth,
        pitchDriftEnabled,
        pitchDriftSpeed,
        pitchDriftRange,
        tremoloEnabled,
        tremoloRate,
        tremoloDepth,
        bassBoostEnabled,
        bassBoostGain,
        bassBoostDynamic,
        dynamicEqEnabled,
        distortionEnabled,
        distortionAmount,
        distortionType,
        flangerEnabled,
        flangerRate,
        flangerDepth,
        flangerFeedback,
        flangerMix,
        phaserEnabled,
        phaserRate,
        phaserDepth,
        phaserFeedback,
        phaserMix,
        delayEnabled,
        delayTime,
        delayFeedback,
        delayMix,
        delayType,
        compressorEnabled,
        compressorThreshold,
        compressorRatio,
        compressorAttack,
        compressorRelease,
        crossfeedEnabled,
        crossfeedStrength,
        stereoWidenEnabled,
        stereoWidenAmount,
        monoMergeEnabled,
        channelSwapEnabled,
        v4aEnabled,
        noiseGateEnabled,
        noiseGateThreshold,
        noiseGateAttack,
        noiseGateRelease,
        expanderEnabled,
        expanderThreshold,
        expanderRatio,
        multibandCompEnabled,
        mbLowFreq,
        mbMidFreq,
        mbThreshold,
        mbRatio,
        limiterEnabled,
        limiterThreshold,
        exciterEnabled,
        exciterAmount,
        exciterFrequency,
        subBassEnabled,
        subBassAmount,
        subBassFrequency,
        deEsserEnabled,
        deEsserThreshold,
        deEsserFrequency,
        agcEnabled,
        agcTargetLevel,
        loFiEnabled,
        loFiSampleRate,
        loFiBitDepth,
        loFiNoise,
        bitcrushEnabled,
        bitcrushBits,
        stereoSeparationEnabled,
        ssWidth,
        ssCenterLevel,
        bypassAll,
        eqEnabled,
        audioBoost,
    } = state;

    const buildSoundEffectSettings = (): SoundEffectSettings => {
        const reverbKind: ReverbKind = activeConvolution.value
            ? "convolution"
            : activeAlgoReverb.value
              ? "algorithmic"
              : "none";
        const reverbPreset =
            activeConvolution.value ?? activeAlgoReverb.value ?? "";
        const spatialMode: SpatialMode = enable3DSurround.value
            ? "surround3d"
            : enable8D.value
              ? "d8"
              : enable36D.value
                ? "d36"
                : enableVirtualSurround.value
                  ? "virtual"
                  : "none";
        const spatialSpeed = enable3DSurround.value
            ? surround3DRotation.value / 3.6
            : enable8D.value
              ? rotationSpeed8D.value
              : enable36D.value
                ? rotationSpeed36D.value
                : 10;
        const spatialRadius = enable3DSurround.value
            ? soundDistance.value / 10
            : enable8D.value
              ? virtualDistance8D.value / 5
              : enable36D.value
                ? virtualDistance36D.value / 5
                : 5;
        return {
            pitchShift: pitchShift.value,
            playbackRate: playbackRate.value,
            preservesPitch: preservesPitch.value,
            reverbKind,
            reverbPreset,
            reverbDry: clamp01(originalGain.value / 100),
            reverbWet: clamp01(envGain.value / 100),
            spatialMode,
            spatialSpeed,
            spatialRadius,
            spatialIntensity: surroundIntensity.value,
            virtualSurroundMode: virtualSurroundMode.value,
            virtualSurroundSpread: virtualSurroundSpread.value,
            vibrato: {
                enabled: vibratoEnabled.value,
                rate: vibratoRate.value,
                depth: vibratoDepth.value,
            },
            pitchDrift: {
                enabled: pitchDriftEnabled.value,
                rate: pitchDriftSpeed.value,
                depth: pitchDriftRange.value,
            },
            tremolo: {
                enabled: tremoloEnabled.value,
                rate: tremoloRate.value,
                depth: tremoloDepth.value,
            },
            flanger: {
                enabled: flangerEnabled.value,
                rate: flangerRate.value,
                depth: flangerDepth.value,
                feedback: flangerFeedback.value,
                mix: flangerMix.value,
            },
            phaser: {
                enabled: phaserEnabled.value,
                rate: phaserRate.value,
                depth: phaserDepth.value,
                feedback: phaserFeedback.value,
                mix: phaserMix.value,
            },
            delay: {
                enabled: delayEnabled.value,
                timeMs: delayTime.value,
                feedback: delayFeedback.value,
                mix: delayMix.value,
                delayType: delayType.value,
            },
            compressor: {
                enabled: compressorEnabled.value,
                threshold: compressorThreshold.value,
                ratio: compressorRatio.value,
                attack: compressorAttack.value,
                release: compressorRelease.value,
            },
            multiband: {
                enabled: multibandCompEnabled.value,
                lowFreq: mbLowFreq.value,
                midFreq: mbMidFreq.value,
                threshold: mbThreshold.value,
                ratio: mbRatio.value,
            },
            limiter: {
                enabled: limiterEnabled.value,
                threshold: limiterThreshold.value,
            },
            noiseGate: {
                enabled: noiseGateEnabled.value,
                threshold: noiseGateThreshold.value,
                attack: noiseGateAttack.value,
                release: noiseGateRelease.value,
            },
            expander: {
                enabled: expanderEnabled.value,
                threshold: expanderThreshold.value,
                ratio: expanderRatio.value,
            },
            agc: {
                enabled: agcEnabled.value,
                targetLevel: agcTargetLevel.value,
            },
            deEsser: {
                enabled: deEsserEnabled.value,
                threshold: deEsserThreshold.value,
                frequency: deEsserFrequency.value,
            },
            distortion: {
                enabled: distortionEnabled.value,
                amount: distortionAmount.value,
                distortionType: distortionType.value,
            },
            exciter: {
                enabled: exciterEnabled.value,
                amount: exciterAmount.value,
                frequency: exciterFrequency.value,
            },
            subBass: {
                enabled: subBassEnabled.value,
                amount: subBassAmount.value,
                frequency: subBassFrequency.value,
            },
            loFi: {
                enabled: loFiEnabled.value,
                sampleRate: loFiSampleRate.value,
                bitDepth: loFiBitDepth.value,
                noise: loFiNoise.value,
            },
            bitcrush: {
                enabled: bitcrushEnabled.value,
                bits: bitcrushBits.value,
            },
            vocalRemoval: vocalRemoval.value,
            stereoWiden: {
                enabled: stereoWidenEnabled.value,
                amount: stereoWidenAmount.value,
            },
            monoMerge: monoMergeEnabled.value,
            channelSwap: channelSwapEnabled.value,
            stereoSeparation: {
                enabled: stereoSeparationEnabled.value,
                width: ssWidth.value,
                centerLevel: ssCenterLevel.value,
            },
            crossfeed: {
                enabled: crossfeedEnabled.value,
                strength: crossfeedStrength.value,
            },
            bassBoost: {
                enabled: bassBoostEnabled.value,
                gain: bassBoostGain.value,
                dynamic: bassBoostDynamic.value,
            },
            dynamicEq: { enabled: dynamicEqEnabled.value },
            v4aEnabled: v4aEnabled.value,
            bypass: bypassAll.value,
            audioBoost: audioBoost.value,
        };
    };

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleBackendSync = (settings: SoundEffectSettings) => {
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
            syncTimer = null;
            // 防抖窗口内宿主可能未就绪/被卸载（测试环境为部分 mock），缺函数时静默跳过
            if (typeof playbackApi.setSoundEffectSettings !== "function") return;
            playbackApi.setSoundEffectSettings(settings).catch((err) => {
                console.warn(
                    "[soundEffectStore] 同步音效参数到 Rust 失败:",
                    err,
                );
            });
        }, 50);
    };
    watchEffect(() => {
        const settings = buildSoundEffectSettings();
        scheduleBackendSync(settings);
    });
    watch(
        [
            originalGain,
            envGain,
            v4aEnabled,
            activeConvolution,
            activeAlgoReverb,
        ],
        () => {
            if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
            }
            playbackApi
                .setSoundEffectSettings(buildSoundEffectSettings())
                .catch((err) => {
                    console.warn(
                        "[soundEffectStore] 即时同步音效参数失败:",
                        err,
                    );
                });
        },
    );

    const buildEqGains = (): number[] =>
        EQ_FREQ_LABELS.map((label) => eqBands[label] ?? 0);

    let eqSyncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleEqSync = () => {
        if (eqSyncTimer) clearTimeout(eqSyncTimer);
        eqSyncTimer = setTimeout(() => {
            eqSyncTimer = null;
            const enabled = !bypassAll.value && eqEnabled.value;
            playbackApi
                .setEqualizerSettings(enabled, 0, buildEqGains())
                .catch((err) => {
                    console.warn(
                        "[soundEffectStore] 同步 10 段 EQ 到 Rust 失败:",
                        err,
                    );
                });
        }, 50);
    };

    watch([() => ({ ...eqBands }), bypassAll, eqEnabled], () =>
        scheduleEqSync(),
    );

    const syncEffectsToBackend = () => {
        if (syncTimer) {
            clearTimeout(syncTimer);
            syncTimer = null;
        }
        playbackApi
            .setSoundEffectSettings(buildSoundEffectSettings())
            .catch((err) => {
                console.warn(
                    "[soundEffectStore] 同步音效参数到 Rust 失败:",
                    err,
                );
            });
    };

    return {
        buildSoundEffectSettings,
        syncEffectsToBackend,
    };
}
