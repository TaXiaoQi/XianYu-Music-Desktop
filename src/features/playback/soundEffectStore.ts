import { defineStore } from "pinia";
import {
    freqsPreset,
    advancedEqPresets,
} from "../../utils/audio/soundEffectEngine";
import { createSoundEffectState } from "./soundEffect/soundEffectState";
import { createReverbControls } from "./soundEffect/soundEffectReverb";
import { createEffectPresets } from "./soundEffect/soundEffectPresets";
import { createSoundEffectBackend } from "./soundEffect/soundEffectBackend";
import { setupEffectPersistence } from "./soundEffect/soundEffectSnapshot";

export const eqPresetNames = freqsPreset.map((p) => p.name);
export const advancedEqPresetNames = advancedEqPresets.map((p) => p.name);

export const useSoundEffectStore = defineStore("soundEffect", () => {
    const state = createSoundEffectState();
    const {
        applyPreset,
        resetEq,
        toggleConvolution,
        toggleAlgoReverb,
        markCustomReverbGain,
        toggleConvolutionCustom,
        toggleAlgoReverbCustom,
    } = createReverbControls(state);
    const {
        saveCustomEqPreset,
        loadCustomEqPreset,
        deleteCustomEqPreset,
        exportEqPresets,
        importEqPresets,
        saveFullEffectPreset,
        loadFullEffectPreset,
        resetAllAdvanced,
    } = createEffectPresets(state);
    const { buildSoundEffectSettings, syncEffectsToBackend } =
        createSoundEffectBackend(state);
    setupEffectPersistence(state);

    // ===== 变调 / 倍速复位 =====
    const resetPitch = () => {
        state.pitchShift.value = 100;
    };
    const resetPlaybackRate = () => {
        state.playbackRate.value = 100;
    };
    // ===== 音频元素连接 =====
    const connectAudio = async (_audio: HTMLAudioElement) => {
        void _audio;
    };
    const disconnectAudio = () => {};

    return {
        ...state,
        applyPreset,
        resetEq,
        toggleConvolution,
        toggleAlgoReverb,
        markCustomReverbGain,
        toggleConvolutionCustom,
        toggleAlgoReverbCustom,
        resetPitch,
        resetPlaybackRate,
        saveCustomEqPreset,
        loadCustomEqPreset,
        deleteCustomEqPreset,
        exportEqPresets,
        importEqPresets,
        saveFullEffectPreset,
        loadFullEffectPreset,
        resetAllAdvanced,
        connectAudio,
        disconnectAudio,
        buildSoundEffectSettings,
        syncEffectsToBackend,
    };
});
