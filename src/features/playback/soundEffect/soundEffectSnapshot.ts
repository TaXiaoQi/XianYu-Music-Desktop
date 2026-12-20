import { watch } from "vue";
import {
    playerStorage,
    playerStorageKeys,
} from "../../../services/storage/playerStorage";
import { localStore } from "../../../services/storage/localStore";
import type { SoundEffectState } from "./soundEffectState";

/** 音效持久化快照（字段全部按可选读取，兼容旧版本缺失字段） */
export interface EffectSnapshot {
    eqBands?: Record<string, number>;
    activeConvolution?: string | null;
    originalGain?: number;
    envGain?: number;
    activeAlgoReverb?: string | null;
    convIsCustom?: boolean;
    algoIsCustom?: boolean;
    convCustomDry?: number;
    convCustomWet?: number;
    algoCustomDry?: number;
    algoCustomWet?: number;
    convCustomBase?: string;
    algoCustomBase?: string;
    pitchShift?: number;
    playbackRate?: number;
    preservesPitch?: boolean;
    enable3DSurround?: boolean;
    surroundIntensity?: number;
    surround3DRotation?: number;
    soundDistance?: number;
    enable8D?: boolean;
    rotationSpeed8D?: number;
    virtualDistance8D?: number;
    enable36D?: boolean;
    rotationSpeed36D?: number;
    virtualDistance36D?: number;
    enableVirtualSurround?: boolean;
    virtualSurroundMode?: string;
    virtualSurroundSpread?: number;
    vocalRemoval?: boolean;
    vibratoEnabled?: boolean;
    vibratoRate?: number;
    vibratoDepth?: number;
    pitchDriftEnabled?: boolean;
    pitchDriftSpeed?: number;
    pitchDriftRange?: number;
    tremoloEnabled?: boolean;
    tremoloRate?: number;
    tremoloDepth?: number;
    bassBoostEnabled?: boolean;
    bassBoostGain?: number;
    bassBoostDynamic?: boolean;
    dynamicEqEnabled?: boolean;
    distortionEnabled?: boolean;
    distortionAmount?: number;
    distortionType?: string;
    flangerEnabled?: boolean;
    flangerRate?: number;
    flangerDepth?: number;
    flangerFeedback?: number;
    flangerMix?: number;
    phaserEnabled?: boolean;
    phaserRate?: number;
    phaserDepth?: number;
    phaserFeedback?: number;
    phaserMix?: number;
    delayEnabled?: boolean;
    delayTime?: number;
    delayFeedback?: number;
    delayMix?: number;
    delayType?: string;
    compressorEnabled?: boolean;
    compressorThreshold?: number;
    compressorRatio?: number;
    compressorAttack?: number;
    compressorRelease?: number;
    crossfeedEnabled?: boolean;
    crossfeedStrength?: number;
    stereoWidenEnabled?: boolean;
    stereoWidenAmount?: number;
    monoMergeEnabled?: boolean;
    channelSwapEnabled?: boolean;
    v4aEnabled?: boolean;
    noiseGateEnabled?: boolean;
    noiseGateThreshold?: number;
    noiseGateAttack?: number;
    noiseGateRelease?: number;
    expanderEnabled?: boolean;
    expanderThreshold?: number;
    expanderRatio?: number;
    multibandCompEnabled?: boolean;
    mbLowFreq?: number;
    mbMidFreq?: number;
    mbThreshold?: number;
    mbRatio?: number;
    limiterEnabled?: boolean;
    limiterThreshold?: number;
    exciterEnabled?: boolean;
    exciterAmount?: number;
    exciterFrequency?: number;
    subBassEnabled?: boolean;
    subBassAmount?: number;
    subBassFrequency?: number;
    deEsserEnabled?: boolean;
    deEsserThreshold?: number;
    deEsserFrequency?: number;
    agcEnabled?: boolean;
    agcTargetLevel?: number;
    loFiEnabled?: boolean;
    loFiSampleRate?: number;
    loFiBitDepth?: number;
    loFiNoise?: number;
    bitcrushEnabled?: boolean;
    bitcrushBits?: number;
    stereoSeparationEnabled?: boolean;
    ssWidth?: number;
    ssCenterLevel?: number;
    bypassAll?: boolean;
    eqEnabled?: boolean;
    audioBoost?: number;
    customEqPresets?: Array<{ name: string; bands: Record<string, number> }>;
    fullEffectPresets?: Array<{ name: string; state: Record<string, unknown> }>;
    // ===== 旧版本快照兼容字段 =====
    enable8DReset?: boolean;
    enable4D?: boolean;
    rotationSpeed8DReset?: number;
    rotationSpeed4D?: number;
    virtualDistance8DReset?: number;
}

/**
 * 音效状态持久化：启动时恢复本地快照，变更时防抖写入。
 */
export function setupEffectPersistence(state: SoundEffectState) {
    const {
        eqBands,
        activeConvolution,
        originalGain,
        envGain,
        activeAlgoReverb,
        convIsCustom,
        algoIsCustom,
        convCustomDry,
        convCustomWet,
        algoCustomDry,
        algoCustomWet,
        convCustomBase,
        algoCustomBase,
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
        customEqPresets,
        fullEffectPresets,
    } = state;

    // ===== [音效持久化] 收集全部需要保存的状态 =====
    const buildEffectSnapshot = (): EffectSnapshot => ({
        eqBands: { ...eqBands },
        activeConvolution: activeConvolution.value,
        originalGain: originalGain.value,
        envGain: envGain.value,
        activeAlgoReverb: activeAlgoReverb.value,
        convIsCustom: convIsCustom.value,
        algoIsCustom: algoIsCustom.value,
        convCustomDry: convCustomDry.value,
        convCustomWet: convCustomWet.value,
        algoCustomDry: algoCustomDry.value,
        algoCustomWet: algoCustomWet.value,
        convCustomBase: convCustomBase.value,
        algoCustomBase: algoCustomBase.value,
        pitchShift: pitchShift.value,
        playbackRate: playbackRate.value,
        preservesPitch: preservesPitch.value,
        enable3DSurround: enable3DSurround.value,
        surroundIntensity: surroundIntensity.value,
        surround3DRotation: surround3DRotation.value,
        soundDistance: soundDistance.value,
        enable8D: enable8D.value,
        rotationSpeed8D: rotationSpeed8D.value,
        virtualDistance8D: virtualDistance8D.value,
        enable36D: enable36D.value,
        rotationSpeed36D: rotationSpeed36D.value,
        virtualDistance36D: virtualDistance36D.value,
        enableVirtualSurround: enableVirtualSurround.value,
        virtualSurroundMode: virtualSurroundMode.value,
        virtualSurroundSpread: virtualSurroundSpread.value,
        vocalRemoval: vocalRemoval.value,
        vibratoEnabled: vibratoEnabled.value,
        vibratoRate: vibratoRate.value,
        vibratoDepth: vibratoDepth.value,
        pitchDriftEnabled: pitchDriftEnabled.value,
        pitchDriftSpeed: pitchDriftSpeed.value,
        pitchDriftRange: pitchDriftRange.value,
        tremoloEnabled: tremoloEnabled.value,
        tremoloRate: tremoloRate.value,
        tremoloDepth: tremoloDepth.value,
        bassBoostEnabled: bassBoostEnabled.value,
        bassBoostGain: bassBoostGain.value,
        bassBoostDynamic: bassBoostDynamic.value,
        dynamicEqEnabled: dynamicEqEnabled.value,
        distortionEnabled: distortionEnabled.value,
        distortionAmount: distortionAmount.value,
        distortionType: distortionType.value,
        flangerEnabled: flangerEnabled.value,
        flangerRate: flangerRate.value,
        flangerDepth: flangerDepth.value,
        flangerFeedback: flangerFeedback.value,
        flangerMix: flangerMix.value,
        phaserEnabled: phaserEnabled.value,
        phaserRate: phaserRate.value,
        phaserDepth: phaserDepth.value,
        phaserFeedback: phaserFeedback.value,
        phaserMix: phaserMix.value,
        delayEnabled: delayEnabled.value,
        delayTime: delayTime.value,
        delayFeedback: delayFeedback.value,
        delayMix: delayMix.value,
        delayType: delayType.value,
        compressorEnabled: compressorEnabled.value,
        compressorThreshold: compressorThreshold.value,
        compressorRatio: compressorRatio.value,
        compressorAttack: compressorAttack.value,
        compressorRelease: compressorRelease.value,
        crossfeedEnabled: crossfeedEnabled.value,
        crossfeedStrength: crossfeedStrength.value,
        stereoWidenEnabled: stereoWidenEnabled.value,
        stereoWidenAmount: stereoWidenAmount.value,
        monoMergeEnabled: monoMergeEnabled.value,
        channelSwapEnabled: channelSwapEnabled.value,
        v4aEnabled: v4aEnabled.value,
        noiseGateEnabled: noiseGateEnabled.value,
        noiseGateThreshold: noiseGateThreshold.value,
        noiseGateAttack: noiseGateAttack.value,
        noiseGateRelease: noiseGateRelease.value,
        expanderEnabled: expanderEnabled.value,
        expanderThreshold: expanderThreshold.value,
        expanderRatio: expanderRatio.value,
        multibandCompEnabled: multibandCompEnabled.value,
        mbLowFreq: mbLowFreq.value,
        mbMidFreq: mbMidFreq.value,
        mbThreshold: mbThreshold.value,
        mbRatio: mbRatio.value,
        limiterEnabled: limiterEnabled.value,
        limiterThreshold: limiterThreshold.value,
        exciterEnabled: exciterEnabled.value,
        exciterAmount: exciterAmount.value,
        exciterFrequency: exciterFrequency.value,
        subBassEnabled: subBassEnabled.value,
        subBassAmount: subBassAmount.value,
        subBassFrequency: subBassFrequency.value,
        deEsserEnabled: deEsserEnabled.value,
        deEsserThreshold: deEsserThreshold.value,
        deEsserFrequency: deEsserFrequency.value,
        agcEnabled: agcEnabled.value,
        agcTargetLevel: agcTargetLevel.value,
        loFiEnabled: loFiEnabled.value,
        loFiSampleRate: loFiSampleRate.value,
        loFiBitDepth: loFiBitDepth.value,
        loFiNoise: loFiNoise.value,
        bitcrushEnabled: bitcrushEnabled.value,
        bitcrushBits: bitcrushBits.value,
        stereoSeparationEnabled: stereoSeparationEnabled.value,
        ssWidth: ssWidth.value,
        ssCenterLevel: ssCenterLevel.value,
        bypassAll: bypassAll.value,
        eqEnabled: eqEnabled.value,
        audioBoost: audioBoost.value,
        customEqPresets: customEqPresets.value,
        fullEffectPresets: fullEffectPresets.value,
    });

    const applyEffectSnapshot = (s: EffectSnapshot) => {
        if (s.eqBands && typeof s.eqBands === "object") {
            for (const key of Object.keys(eqBands)) {
                const v = (s.eqBands as Record<string, number>)[key];
                if (typeof v === "number") eqBands[key] = v;
            }
        }
        if (
            typeof s.activeConvolution === "string" ||
            s.activeConvolution === null
        )
            activeConvolution.value = s.activeConvolution;
        if (typeof s.originalGain === "number")
            originalGain.value = s.originalGain;
        if (typeof s.envGain === "number") envGain.value = s.envGain;
        if (
            typeof s.activeAlgoReverb === "string" ||
            s.activeAlgoReverb === null
        )
            activeAlgoReverb.value = s.activeAlgoReverb;
        if (typeof s.convIsCustom === "boolean")
            convIsCustom.value = s.convIsCustom;
        if (typeof s.algoIsCustom === "boolean")
            algoIsCustom.value = s.algoIsCustom;
        if (typeof s.convCustomDry === "number")
            convCustomDry.value = s.convCustomDry;
        if (typeof s.convCustomWet === "number")
            convCustomWet.value = s.convCustomWet;
        if (typeof s.algoCustomDry === "number")
            algoCustomDry.value = s.algoCustomDry;
        if (typeof s.algoCustomWet === "number")
            algoCustomWet.value = s.algoCustomWet;
        if (typeof s.convCustomBase === "string")
            convCustomBase.value = s.convCustomBase;
        if (typeof s.algoCustomBase === "string")
            algoCustomBase.value = s.algoCustomBase;
        if (typeof s.pitchShift === "number") pitchShift.value = s.pitchShift;
        if (typeof s.playbackRate === "number")
            playbackRate.value = s.playbackRate;
        if (typeof s.preservesPitch === "boolean")
            preservesPitch.value = s.preservesPitch;
        if (typeof s.enable3DSurround === "boolean")
            enable3DSurround.value = s.enable3DSurround;
        if (typeof s.surroundIntensity === "number")
            surroundIntensity.value = s.surroundIntensity;
        if (typeof s.surround3DRotation === "number")
            surround3DRotation.value = s.surround3DRotation;
        if (typeof s.soundDistance === "number")
            soundDistance.value = s.soundDistance;
        if (typeof s.enable8D === "boolean") enable8D.value = s.enable8D;
        if (typeof s.rotationSpeed8D === "number")
            rotationSpeed8D.value = s.rotationSpeed8D;
        if (typeof s.virtualDistance8D === "number")
            virtualDistance8D.value = s.virtualDistance8D;
        if (typeof s.enable36D === "boolean") {
            enable36D.value = s.enable36D;
        } else if (s.enable8DReset === true || s.enable4D === true) {
            enable36D.value = true;
        }
        if (typeof s.rotationSpeed36D === "number") {
            rotationSpeed36D.value = s.rotationSpeed36D;
        } else if (typeof s.rotationSpeed8DReset === "number") {
            rotationSpeed36D.value = s.rotationSpeed8DReset;
        } else if (typeof s.rotationSpeed4D === "number") {
            rotationSpeed36D.value = s.rotationSpeed4D;
        }
        if (typeof s.virtualDistance36D === "number") {
            virtualDistance36D.value = s.virtualDistance36D;
        } else if (typeof s.virtualDistance8DReset === "number") {
            virtualDistance36D.value = s.virtualDistance8DReset;
        }
        if (typeof s.enableVirtualSurround === "boolean")
            enableVirtualSurround.value = s.enableVirtualSurround;
        if (s.virtualSurroundMode === "5.1" || s.virtualSurroundMode === "7.1")
            virtualSurroundMode.value = s.virtualSurroundMode;
        if (typeof s.virtualSurroundSpread === "number")
            virtualSurroundSpread.value = s.virtualSurroundSpread;
        if (typeof s.vocalRemoval === "boolean")
            vocalRemoval.value = s.vocalRemoval;
        if (typeof s.vibratoEnabled === "boolean")
            vibratoEnabled.value = s.vibratoEnabled;
        if (typeof s.vibratoRate === "number")
            vibratoRate.value = s.vibratoRate;
        if (typeof s.vibratoDepth === "number")
            vibratoDepth.value = s.vibratoDepth;
        if (typeof s.pitchDriftEnabled === "boolean")
            pitchDriftEnabled.value = s.pitchDriftEnabled;
        if (typeof s.pitchDriftSpeed === "number")
            pitchDriftSpeed.value = Math.min(
                5,
                Math.max(0.1, s.pitchDriftSpeed),
            );
        if (typeof s.pitchDriftRange === "number")
            pitchDriftRange.value = s.pitchDriftRange;
        if (typeof s.tremoloEnabled === "boolean")
            tremoloEnabled.value = s.tremoloEnabled;
        if (typeof s.tremoloRate === "number")
            tremoloRate.value = s.tremoloRate;
        if (typeof s.tremoloDepth === "number")
            tremoloDepth.value = s.tremoloDepth;
        if (typeof s.bassBoostEnabled === "boolean")
            bassBoostEnabled.value = s.bassBoostEnabled;
        if (typeof s.bassBoostGain === "number")
            bassBoostGain.value = s.bassBoostGain;
        if (typeof s.bassBoostDynamic === "boolean")
            bassBoostDynamic.value = s.bassBoostDynamic;
        if (typeof s.dynamicEqEnabled === "boolean")
            dynamicEqEnabled.value = s.dynamicEqEnabled;
        if (typeof s.distortionEnabled === "boolean")
            distortionEnabled.value = s.distortionEnabled;
        if (typeof s.distortionAmount === "number")
            distortionAmount.value = s.distortionAmount;
        if (s.distortionType === "soft" || s.distortionType === "hard")
            distortionType.value = s.distortionType;
        if (typeof s.flangerEnabled === "boolean")
            flangerEnabled.value = s.flangerEnabled;
        if (typeof s.flangerRate === "number")
            flangerRate.value = s.flangerRate;
        if (typeof s.flangerDepth === "number")
            flangerDepth.value = s.flangerDepth;
        if (typeof s.flangerFeedback === "number")
            flangerFeedback.value = s.flangerFeedback;
        if (typeof s.flangerMix === "number") flangerMix.value = s.flangerMix;
        if (typeof s.phaserEnabled === "boolean")
            phaserEnabled.value = s.phaserEnabled;
        if (typeof s.phaserRate === "number") phaserRate.value = s.phaserRate;
        if (typeof s.phaserDepth === "number")
            phaserDepth.value = s.phaserDepth;
        if (typeof s.phaserFeedback === "number")
            phaserFeedback.value = s.phaserFeedback;
        if (typeof s.phaserMix === "number") phaserMix.value = s.phaserMix;
        if (typeof s.delayEnabled === "boolean")
            delayEnabled.value = s.delayEnabled;
        if (typeof s.delayTime === "number") delayTime.value = s.delayTime;
        if (typeof s.delayFeedback === "number")
            delayFeedback.value = s.delayFeedback;
        if (typeof s.delayMix === "number") delayMix.value = s.delayMix;
        if (s.delayType === "single" || s.delayType === "pingpong")
            delayType.value = s.delayType;
        if (typeof s.compressorEnabled === "boolean")
            compressorEnabled.value = s.compressorEnabled;
        if (typeof s.compressorThreshold === "number")
            compressorThreshold.value = s.compressorThreshold;
        if (typeof s.compressorRatio === "number")
            compressorRatio.value = s.compressorRatio;
        if (typeof s.compressorAttack === "number")
            compressorAttack.value = s.compressorAttack;
        if (typeof s.compressorRelease === "number")
            compressorRelease.value = s.compressorRelease;
        if (typeof s.crossfeedEnabled === "boolean")
            crossfeedEnabled.value = s.crossfeedEnabled;
        if (typeof s.crossfeedStrength === "number")
            crossfeedStrength.value = s.crossfeedStrength;
        if (typeof s.stereoWidenEnabled === "boolean")
            stereoWidenEnabled.value = s.stereoWidenEnabled;
        if (typeof s.stereoWidenAmount === "number")
            stereoWidenAmount.value = s.stereoWidenAmount;
        if (typeof s.monoMergeEnabled === "boolean")
            monoMergeEnabled.value = s.monoMergeEnabled;
        if (typeof s.channelSwapEnabled === "boolean")
            channelSwapEnabled.value = s.channelSwapEnabled;
        if (typeof s.v4aEnabled === "boolean") v4aEnabled.value = s.v4aEnabled;
        if (typeof s.noiseGateEnabled === "boolean")
            noiseGateEnabled.value = s.noiseGateEnabled;
        if (typeof s.noiseGateThreshold === "number")
            noiseGateThreshold.value = s.noiseGateThreshold;
        if (typeof s.noiseGateAttack === "number")
            noiseGateAttack.value = s.noiseGateAttack;
        if (typeof s.noiseGateRelease === "number")
            noiseGateRelease.value = s.noiseGateRelease;
        if (typeof s.expanderEnabled === "boolean")
            expanderEnabled.value = s.expanderEnabled;
        if (typeof s.expanderThreshold === "number")
            expanderThreshold.value = s.expanderThreshold;
        if (typeof s.expanderRatio === "number")
            expanderRatio.value = s.expanderRatio;
        if (typeof s.multibandCompEnabled === "boolean")
            multibandCompEnabled.value = s.multibandCompEnabled;
        if (typeof s.mbLowFreq === "number") mbLowFreq.value = s.mbLowFreq;
        if (typeof s.mbMidFreq === "number") mbMidFreq.value = s.mbMidFreq;
        if (typeof s.mbThreshold === "number")
            mbThreshold.value = s.mbThreshold;
        if (typeof s.mbRatio === "number") mbRatio.value = s.mbRatio;
        if (typeof s.limiterEnabled === "boolean")
            limiterEnabled.value = s.limiterEnabled;
        if (typeof s.limiterThreshold === "number")
            limiterThreshold.value = s.limiterThreshold;
        if (typeof s.exciterEnabled === "boolean")
            exciterEnabled.value = s.exciterEnabled;
        if (typeof s.exciterAmount === "number")
            exciterAmount.value = s.exciterAmount;
        if (typeof s.exciterFrequency === "number")
            exciterFrequency.value = s.exciterFrequency;
        if (typeof s.subBassEnabled === "boolean")
            subBassEnabled.value = s.subBassEnabled;
        if (typeof s.subBassAmount === "number")
            subBassAmount.value = s.subBassAmount;
        if (typeof s.subBassFrequency === "number")
            subBassFrequency.value = s.subBassFrequency;
        if (typeof s.deEsserEnabled === "boolean")
            deEsserEnabled.value = s.deEsserEnabled;
        if (typeof s.deEsserThreshold === "number")
            deEsserThreshold.value = s.deEsserThreshold;
        if (typeof s.deEsserFrequency === "number")
            deEsserFrequency.value = s.deEsserFrequency;
        if (typeof s.agcEnabled === "boolean") agcEnabled.value = s.agcEnabled;
        if (typeof s.agcTargetLevel === "number")
            agcTargetLevel.value = s.agcTargetLevel;
        if (typeof s.loFiEnabled === "boolean")
            loFiEnabled.value = s.loFiEnabled;
        if (typeof s.loFiSampleRate === "number")
            loFiSampleRate.value = s.loFiSampleRate;
        if (typeof s.loFiBitDepth === "number")
            loFiBitDepth.value = s.loFiBitDepth;
        if (typeof s.loFiNoise === "number") loFiNoise.value = s.loFiNoise;
        if (typeof s.bitcrushEnabled === "boolean")
            bitcrushEnabled.value = s.bitcrushEnabled;
        if (typeof s.bitcrushBits === "number")
            bitcrushBits.value = s.bitcrushBits;
        if (typeof s.stereoSeparationEnabled === "boolean")
            stereoSeparationEnabled.value = s.stereoSeparationEnabled;
        if (typeof s.ssWidth === "number") ssWidth.value = s.ssWidth;
        if (typeof s.ssCenterLevel === "number")
            ssCenterLevel.value = s.ssCenterLevel;
        if (typeof s.bypassAll === "boolean") bypassAll.value = s.bypassAll;
        if (typeof s.eqEnabled === "boolean") eqEnabled.value = s.eqEnabled;
        if (typeof s.audioBoost === "number") audioBoost.value = s.audioBoost;
        if (Array.isArray(s.customEqPresets))
            customEqPresets.value = s.customEqPresets;
        if (Array.isArray(s.fullEffectPresets))
            fullEffectPresets.value = s.fullEffectPresets;
    };

    // ===== [音效持久化] 启动恢复 =====
    try {
        const savedEffect = playerStorage.readObject<EffectSnapshot>(
            playerStorageKeys.soundEffectState,
        );
        if (savedEffect && typeof savedEffect === "object") {
            applyEffectSnapshot(savedEffect);
        }
    } catch (err) {
        console.warn("[soundEffectStore] 恢复音效状态失败（使用默认值）:", err);
    }
    // ===== [音效持久化] 变更时保存（防抖，避免拖动滑块时频繁写入）=====
    let effectPersistTimer: ReturnType<typeof setTimeout> | null = null;
    const persistEffectState = () => {
        if (effectPersistTimer) clearTimeout(effectPersistTimer);
        effectPersistTimer = setTimeout(() => {
            try {
                localStore.setJson(
                    playerStorageKeys.soundEffectState,
                    buildEffectSnapshot(),
                );
            } catch (err) {
                console.warn("[soundEffectStore] 保存音效状态失败:", err);
            }
        }, 150);
    };
    watch(
        [
            eqBands,
            activeConvolution,
            originalGain,
            envGain,
            activeAlgoReverb,
            convIsCustom,
            algoIsCustom,
            convCustomDry,
            convCustomWet,
            algoCustomDry,
            algoCustomWet,
            convCustomBase,
            algoCustomBase,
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
            customEqPresets,
            fullEffectPresets,
        ],
        persistEffectState,
        { deep: true },
    );
}
