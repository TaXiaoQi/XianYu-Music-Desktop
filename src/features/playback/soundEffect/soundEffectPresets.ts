import type { SoundEffectState } from "./soundEffectState";

/** 整套音效预设保存的状态结构（按快照字段名读取） */
interface FullEffectState {
    eqBands?: Record<string, number>;
    activeConvolution?: string | null;
    activeAlgoReverb?: string | null;
    vocalRemoval?: unknown;
    noiseGateEnabled?: unknown;
    expanderEnabled?: unknown;
    vibratoEnabled?: unknown;
    pitchDriftEnabled?: unknown;
    tremoloEnabled?: unknown;
    bassBoostEnabled?: unknown;
    subBassEnabled?: unknown;
    dynamicEqEnabled?: unknown;
    exciterEnabled?: unknown;
    deEsserEnabled?: unknown;
    distortionEnabled?: unknown;
    flangerEnabled?: unknown;
    phaserEnabled?: unknown;
    delayEnabled?: unknown;
    compressorEnabled?: unknown;
    multibandCompEnabled?: unknown;
    limiterEnabled?: unknown;
    agcEnabled?: unknown;
    loFiEnabled?: unknown;
    bitcrushEnabled?: unknown;
    stereoSeparationEnabled?: unknown;
    crossfeedEnabled?: unknown;
    stereoWidenEnabled?: unknown;
    v4aEnabled?: unknown;
}

/**
 * 自定义 EQ 预设（保存/加载/删除/导入导出）与整套音效预设的保存/加载，
 * 以及高级音效一键复位。
 */
export function createEffectPresets(state: SoundEffectState) {
    const {
        eqBands,
        activeConvolution,
        activeAlgoReverb,
        vocalRemoval,
        noiseGateEnabled,
        expanderEnabled,
        vibratoEnabled,
        pitchDriftEnabled,
        tremoloEnabled,
        bassBoostEnabled,
        subBassEnabled,
        dynamicEqEnabled,
        exciterEnabled,
        deEsserEnabled,
        distortionEnabled,
        flangerEnabled,
        phaserEnabled,
        delayEnabled,
        compressorEnabled,
        multibandCompEnabled,
        limiterEnabled,
        agcEnabled,
        loFiEnabled,
        bitcrushEnabled,
        stereoSeparationEnabled,
        crossfeedEnabled,
        stereoWidenEnabled,
        monoMergeEnabled,
        channelSwapEnabled,
        v4aEnabled,
        customEqPresets,
        fullEffectPresets,
    } = state;

    // ===== 自定义 EQ 预设保存/导入/导出 =====
    const saveCustomEqPreset = (name: string) => {
        const preset = { name, bands: { ...eqBands } };
        const idx = customEqPresets.value.findIndex((p) => p.name === name);
        if (idx >= 0) {
            customEqPresets.value[idx] = preset;
        } else {
            customEqPresets.value.push(preset);
        }
    };
    const loadCustomEqPreset = (name: string) => {
        const preset = customEqPresets.value.find((p) => p.name === name);
        if (!preset) return;
        for (const key of Object.keys(eqBands)) {
            eqBands[key] = preset.bands[key] || 0;
        }
    };
    const deleteCustomEqPreset = (name: string) => {
        customEqPresets.value = customEqPresets.value.filter(
            (p) => p.name !== name,
        );
    };
    const exportEqPresets = () => {
        return JSON.stringify(customEqPresets.value);
    };
    const importEqPresets = (json: string) => {
        try {
            const parsed: unknown = JSON.parse(json);
            if (Array.isArray(parsed)) {
                customEqPresets.value = parsed as Array<{
                    name: string;
                    bands: Record<string, number>;
                }>;
            }
        } catch {}
    };
    // ===== 整套音效预设保存/加载 =====
    const saveFullEffectPreset = (name: string) => {
        const snapshot = {
            eqBands: { ...eqBands },
            activeConvolution: activeConvolution.value,
            activeAlgoReverb: activeAlgoReverb.value,
            vocalRemoval: vocalRemoval.value,
            noiseGateEnabled: noiseGateEnabled.value,
            expanderEnabled: expanderEnabled.value,
            vibratoEnabled: vibratoEnabled.value,
            pitchDriftEnabled: pitchDriftEnabled.value,
            tremoloEnabled: tremoloEnabled.value,
            bassBoostEnabled: bassBoostEnabled.value,
            subBassEnabled: subBassEnabled.value,
            dynamicEqEnabled: dynamicEqEnabled.value,
            exciterEnabled: exciterEnabled.value,
            deEsserEnabled: deEsserEnabled.value,
            distortionEnabled: distortionEnabled.value,
            flangerEnabled: flangerEnabled.value,
            phaserEnabled: phaserEnabled.value,
            delayEnabled: delayEnabled.value,
            compressorEnabled: compressorEnabled.value,
            multibandCompEnabled: multibandCompEnabled.value,
            limiterEnabled: limiterEnabled.value,
            agcEnabled: agcEnabled.value,
            loFiEnabled: loFiEnabled.value,
            bitcrushEnabled: bitcrushEnabled.value,
            stereoSeparationEnabled: stereoSeparationEnabled.value,
            crossfeedEnabled: crossfeedEnabled.value,
            stereoWidenEnabled: stereoWidenEnabled.value,
            v4aEnabled: v4aEnabled.value,
        };
        const idx = fullEffectPresets.value.findIndex((p) => p.name === name);
        if (idx >= 0) {
            fullEffectPresets.value[idx] = { name, state: snapshot };
        } else {
            fullEffectPresets.value.push({ name, state: snapshot });
        }
    };
    const loadFullEffectPreset = (name: string) => {
        const preset = fullEffectPresets.value.find((p) => p.name === name);
        if (!preset) return;
        const s = preset.state as FullEffectState;
        if (s.eqBands)
            for (const key of Object.keys(eqBands))
                eqBands[key] = s.eqBands[key] || 0;
        activeConvolution.value = s.activeConvolution || null;
        activeAlgoReverb.value = s.activeAlgoReverb || null;
        vocalRemoval.value = !!s.vocalRemoval;
        noiseGateEnabled.value = !!s.noiseGateEnabled;
        expanderEnabled.value = !!s.expanderEnabled;
        vibratoEnabled.value = !!s.vibratoEnabled;
        pitchDriftEnabled.value = !!s.pitchDriftEnabled;
        tremoloEnabled.value = !!s.tremoloEnabled;
        bassBoostEnabled.value = !!s.bassBoostEnabled;
        subBassEnabled.value = !!s.subBassEnabled;
        dynamicEqEnabled.value = !!s.dynamicEqEnabled;
        exciterEnabled.value = !!s.exciterEnabled;
        deEsserEnabled.value = !!s.deEsserEnabled;
        distortionEnabled.value = !!s.distortionEnabled;
        flangerEnabled.value = !!s.flangerEnabled;
        phaserEnabled.value = !!s.phaserEnabled;
        delayEnabled.value = !!s.delayEnabled;
        compressorEnabled.value = !!s.compressorEnabled;
        multibandCompEnabled.value = !!s.multibandCompEnabled;
        limiterEnabled.value = !!s.limiterEnabled;
        agcEnabled.value = !!s.agcEnabled;
        loFiEnabled.value = !!s.loFiEnabled;
        bitcrushEnabled.value = !!s.bitcrushEnabled;
        stereoSeparationEnabled.value = !!s.stereoSeparationEnabled;
        crossfeedEnabled.value = !!s.crossfeedEnabled;
        stereoWidenEnabled.value = !!s.stereoWidenEnabled;
        v4aEnabled.value = !!s.v4aEnabled;
    };
    const resetAllAdvanced = () => {
        vocalRemoval.value = false;
        noiseGateEnabled.value = false;
        expanderEnabled.value = false;
        vibratoEnabled.value = false;
        pitchDriftEnabled.value = false;
        tremoloEnabled.value = false;
        bassBoostEnabled.value = false;
        subBassEnabled.value = false;
        dynamicEqEnabled.value = false;
        exciterEnabled.value = false;
        deEsserEnabled.value = false;
        distortionEnabled.value = false;
        flangerEnabled.value = false;
        phaserEnabled.value = false;
        delayEnabled.value = false;
        compressorEnabled.value = false;
        multibandCompEnabled.value = false;
        limiterEnabled.value = false;
        agcEnabled.value = false;
        loFiEnabled.value = false;
        bitcrushEnabled.value = false;
        stereoSeparationEnabled.value = false;
        crossfeedEnabled.value = false;
        stereoWidenEnabled.value = false;
        monoMergeEnabled.value = false;
        channelSwapEnabled.value = false;
        v4aEnabled.value = false;
        activeAlgoReverb.value = null;
    };

    return {
        saveCustomEqPreset,
        loadCustomEqPreset,
        deleteCustomEqPreset,
        exportEqPresets,
        importEqPresets,
        saveFullEffectPreset,
        loadFullEffectPreset,
        resetAllAdvanced,
    };
}
