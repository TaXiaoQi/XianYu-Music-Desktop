import type { SoundEffectState } from "./soundEffectState";
import type { Ref } from "vue";

const PRESET_BOOL_FLAGS = [
    "vocalRemoval", "noiseGateEnabled", "expanderEnabled", "vibratoEnabled",
    "pitchDriftEnabled", "tremoloEnabled", "bassBoostEnabled", "subBassEnabled",
    "dynamicEqEnabled", "exciterEnabled", "deEsserEnabled", "distortionEnabled",
    "flangerEnabled", "phaserEnabled", "delayEnabled", "compressorEnabled",
    "multibandCompEnabled", "limiterEnabled", "agcEnabled", "loFiEnabled", "bitcrushEnabled",
    "stereoSeparationEnabled", "crossfeedEnabled", "stereoWidenEnabled", "v4aEnabled",
] as const;

const RESET_BOOL_FLAGS = [
    "vocalRemoval", "noiseGateEnabled", "expanderEnabled", "vibratoEnabled",
    "pitchDriftEnabled", "tremoloEnabled", "bassBoostEnabled", "subBassEnabled",
    "dynamicEqEnabled", "exciterEnabled", "deEsserEnabled", "distortionEnabled",
    "flangerEnabled", "phaserEnabled", "delayEnabled", "compressorEnabled",
    "multibandCompEnabled", "limiterEnabled", "agcEnabled", "loFiEnabled", "bitcrushEnabled",
    "stereoSeparationEnabled", "crossfeedEnabled", "stereoWidenEnabled", "monoMergeEnabled",
    "channelSwapEnabled", "v4aEnabled",
] as const;

type FullEffectState = {
    eqBands?: Record<string, number>;
    activeConvolution?: string | null;
    activeAlgoReverb?: string | null;
} & Record<string, unknown>;

/**
 * 自定义 EQ 预设（保存/加载/删除/导入导出）与整套音效预设的保存/加载，
 * 以及高级音效一键复位。
 */
export function createEffectPresets(state: SoundEffectState) {
    const { eqBands, activeConvolution, activeAlgoReverb, customEqPresets, fullEffectPresets } = state;
    const boolRef = (key: string): Ref<boolean> => state[key as keyof SoundEffectState] as Ref<boolean>;

    // ===== 自定义 EQ 预设保存/导入/导出 =====
    const saveCustomEqPreset = (name: string) => {
        const preset = { name, bands: { ...eqBands } };
        const idx = customEqPresets.value.findIndex((p) => p.name === name);
        if (idx >= 0) customEqPresets.value[idx] = preset;
        else customEqPresets.value.push(preset);
    };
    const loadCustomEqPreset = (name: string) => {
        const preset = customEqPresets.value.find((p) => p.name === name);
        if (!preset) return;
        for (const key of Object.keys(eqBands)) eqBands[key] = preset.bands[key] || 0;
    };
    const deleteCustomEqPreset = (name: string) => {
        customEqPresets.value = customEqPresets.value.filter((p) => p.name !== name);
    };
    const exportEqPresets = () => JSON.stringify(customEqPresets.value);
    const importEqPresets = (json: string) => {
        try {
            const parsed: unknown = JSON.parse(json);
            if (Array.isArray(parsed)) {
                customEqPresets.value = parsed as Array<{ name: string; bands: Record<string, number> }>;
            }
        } catch {}
    };

    // ===== 整套音效预设保存/加载 =====
    const saveFullEffectPreset = (name: string) => {
        const snapshot: Record<string, unknown> = {
            eqBands: { ...eqBands },
            activeConvolution: activeConvolution.value,
            activeAlgoReverb: activeAlgoReverb.value,
        };
        for (const key of PRESET_BOOL_FLAGS) snapshot[key] = boolRef(key).value;
        const idx = fullEffectPresets.value.findIndex((p) => p.name === name);
        if (idx >= 0) fullEffectPresets.value[idx] = { name, state: snapshot };
        else fullEffectPresets.value.push({ name, state: snapshot });
    };
    const loadFullEffectPreset = (name: string) => {
        const preset = fullEffectPresets.value.find((p) => p.name === name);
        if (!preset) return;
        const s = preset.state as FullEffectState;
        if (s.eqBands) for (const key of Object.keys(eqBands)) eqBands[key] = s.eqBands[key] || 0;
        activeConvolution.value = s.activeConvolution || null;
        activeAlgoReverb.value = s.activeAlgoReverb || null;
        for (const key of PRESET_BOOL_FLAGS) boolRef(key).value = !!s[key];
    };
    const resetAllAdvanced = () => {
        for (const key of RESET_BOOL_FLAGS) boolRef(key).value = false;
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
