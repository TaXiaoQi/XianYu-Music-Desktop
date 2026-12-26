import { computed, reactive, ref, watch, type Ref } from "vue";

/** 全部标量音效 ref 的出厂值表：由统一工厂生成响应式 ref，返回键与类型一一对应。 */
const scalarDefaults = {
    activeConvolution: null as string | null, originalGain: 0, envGain: 100, convIsCustom: false,
    algoIsCustom: false, convCustomDry: 80, convCustomWet: 40, algoCustomDry: 85, algoCustomWet: 40,
    convCustomBase: "hall", algoCustomBase: "algoHall", activeAlgoReverb: null as string | null,
    pitchShift: 100, playbackRate: 100, preservesPitch: true, enable3DSurround: false,
    surroundIntensity: 9, surround3DRotation: 6.5, soundDistance: 9, enable8D: false, rotationSpeed8D: 10,
    virtualDistance8D: 5, enable36D: false, rotationSpeed36D: 10, virtualDistance36D: 5,
    enableVirtualSurround: false, virtualSurroundMode: "7.1" as "5.1" | "7.1", virtualSurroundSpread: 10,
    vocalRemoval: false, vibratoEnabled: false, vibratoRate: 5, vibratoDepth: 3, pitchDriftEnabled: false,
    pitchDriftSpeed: 1, pitchDriftRange: 10, tremoloEnabled: false, tremoloRate: 6, tremoloDepth: 30,
    bassBoostEnabled: false, bassBoostGain: 6, bassBoostDynamic: true, dynamicEqEnabled: false,
    distortionEnabled: false, distortionAmount: 10, distortionType: "soft" as "soft" | "hard",
    flangerEnabled: false, flangerRate: 0.5, flangerDepth: 2, flangerFeedback: 30, flangerMix: 35,
    phaserEnabled: false, phaserRate: 0.5, phaserDepth: 1, phaserFeedback: 30, phaserMix: 50,
    delayEnabled: false, delayTime: 300, delayFeedback: 40, delayMix: 30,
    delayType: "single" as "single" | "pingpong", compressorEnabled: false, compressorThreshold: -18,
    compressorRatio: 4, compressorAttack: 8, compressorRelease: 400, crossfeedEnabled: false,
    crossfeedStrength: 30, stereoWidenEnabled: false, stereoWidenAmount: 1.5, monoMergeEnabled: false,
    channelSwapEnabled: false, v4aEnabled: false, noiseGateEnabled: false, noiseGateThreshold: -60,
    noiseGateAttack: 5, noiseGateRelease: 50, expanderEnabled: false, expanderThreshold: -40,
    expanderRatio: 2, multibandCompEnabled: false, mbLowFreq: 200, mbMidFreq: 2000, mbThreshold: -20,
    mbRatio: 3, limiterEnabled: false, limiterThreshold: -1, exciterEnabled: false, exciterAmount: 20,
    exciterFrequency: 3000, subBassEnabled: false, subBassAmount: 30, subBassFrequency: 120,
    deEsserEnabled: false, deEsserThreshold: -20, deEsserFrequency: 6000, agcEnabled: false,
    agcTargetLevel: 50, loFiEnabled: false, loFiSampleRate: 8000, loFiBitDepth: 8, loFiNoise: 20,
    bitcrushEnabled: false, bitcrushBits: 6, stereoSeparationEnabled: false, ssWidth: 100,
    ssCenterLevel: 100, bypassAll: false, eqEnabled: true, audioBoost: 0
};

function toRefsMap<T extends Record<string, unknown>>(defaults: T): { [K in keyof T]: Ref<T[K]> } {
    const out = {} as { [K in keyof T]: Ref<T[K]> };
    for (const key of Object.keys(defaults) as Array<keyof T>) {
        out[key] = ref(defaults[key]) as unknown as Ref<T[keyof T]>;
    }
    return out;
}

const EQ_BAND_KEYS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"] as const;

/**
 * 音效 store 的全部响应式状态：均衡器、混响、空间音效、高级音效、
 * 旁通/总开关与预设列表。逻辑处理拆分在同目录各模块，由 soundEffectStore 组合。
 */
export function createSoundEffectState() {
    const eqBands = reactive<Record<string, number>>(Object.fromEntries(EQ_BAND_KEYS.map((k) => [k, 0])));
    const refs = toRefsMap(scalarDefaults);
    const { activeConvolution, activeAlgoReverb, enable3DSurround, enable8D, enable36D, enableVirtualSurround, bypassAll } = refs;

    // 空间音效互斥：开启任一模式时同步关闭其余模式
    const disableOtherSpatial = (current: string) => {
        if (current !== "3d" && enable3DSurround.value) enable3DSurround.value = false;
        if (current !== "8d" && enable8D.value) enable8D.value = false;
        if (current !== "36d" && enable36D.value) enable36D.value = false;
        if (current !== "virtual" && enableVirtualSurround.value) enableVirtualSurround.value = false;
    };
    const spatialToggles: Array<[string, Ref<boolean>]> = [
        ["3d", enable3DSurround], ["8d", enable8D],
        ["36d", enable36D], ["virtual", enableVirtualSurround],
    ];
    for (const [mode, toggle] of spatialToggles) {
        watch(toggle, (val) => { if (val) disableOtherSpatial(mode); }, { flush: "sync" });
    }

    // 均衡器总开关：关闭后 10 段 EQ 与内置/衍生预设旁通（增益与自定义预设保留），
    // 对齐移动端「启用均衡器」。不影响动态均衡等其他效果。
    const anyEffectFlags: Array<Ref<boolean>> = [
        enable3DSurround, enable8D, enable36D, enableVirtualSurround, refs.vocalRemoval,
        refs.vibratoEnabled, refs.pitchDriftEnabled, refs.tremoloEnabled, refs.bassBoostEnabled,
        refs.dynamicEqEnabled, refs.distortionEnabled, refs.flangerEnabled, refs.phaserEnabled,
        refs.delayEnabled, refs.compressorEnabled, refs.crossfeedEnabled, refs.stereoWidenEnabled,
        refs.monoMergeEnabled, refs.channelSwapEnabled, refs.v4aEnabled, refs.noiseGateEnabled,
        refs.expanderEnabled, refs.multibandCompEnabled, refs.limiterEnabled, refs.exciterEnabled,
        refs.subBassEnabled, refs.deEsserEnabled, refs.agcEnabled, refs.loFiEnabled,
        refs.bitcrushEnabled, refs.stereoSeparationEnabled,
    ];
    const anyEffectEnabled = computed(
        () =>
            activeConvolution.value != null ||
            activeAlgoReverb.value != null ||
            anyEffectFlags.some((flag) => flag.value),
    );
    let prevAnyEffectEnabled = anyEffectEnabled.value;
    watch(anyEffectEnabled, (now) => {
        if (now && !prevAnyEffectEnabled && bypassAll.value) bypassAll.value = false;
        prevAnyEffectEnabled = now;
    });

    const customEqPresets = ref<Array<{ name: string; bands: Record<string, number> }>>([]);
    const fullEffectPresets = ref<Array<{ name: string; state: Record<string, unknown> }>>([]);

    return {
        eqBands,
        ...refs,
        customEqPresets,
        fullEffectPresets,
    };
}

export type SoundEffectState = ReturnType<typeof createSoundEffectState>;
