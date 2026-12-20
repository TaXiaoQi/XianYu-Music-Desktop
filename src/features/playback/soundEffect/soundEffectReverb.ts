import { watch } from "vue";
import {
    freqsPreset,
    convolutions,
    advancedEqPresets,
    algorithmicReverbs,
} from "../../../utils/audio/soundEffectEngine";
import type { SoundEffectState } from "./soundEffectState";

const EQ_FREQ_KEYS = [
    "hz31",
    "hz62",
    "hz125",
    "hz250",
    "hz500",
    "hz1000",
    "hz2000",
    "hz4000",
    "hz8000",
    "hz16000",
] as const;

type EqFreqKey = (typeof EQ_FREQ_KEYS)[number];
type EqPreset = { name: string } & Record<EqFreqKey, number>;

const EQ_PRESETS: ReadonlyArray<EqPreset> = [
    ...freqsPreset,
    ...advancedEqPresets,
];

/**
 * 均衡器预设应用/重置与卷积、算法混响的切换、自定义干湿槽控制。
 */
export function createReverbControls(state: SoundEffectState) {
    const {
        eqBands,
        activeConvolution,
        originalGain,
        envGain,
        convIsCustom,
        algoIsCustom,
        convCustomDry,
        convCustomWet,
        algoCustomDry,
        algoCustomWet,
        convCustomBase,
        algoCustomBase,
        activeAlgoReverb,
    } = state;

    const applyPreset = (presetName: string) => {
        const preset = EQ_PRESETS.find((p) => p.name === presetName);
        if (!preset) return;
        const keys = Object.keys(eqBands);
        keys.forEach((label, i) => {
            eqBands[label] = preset[EQ_FREQ_KEYS[i]];
        });
    };
    const resetEq = () => {
        for (const key of Object.keys(eqBands)) {
            eqBands[key] = 0;
        }
    };

    watch(activeConvolution, (label) => {
        if (convIsCustom.value) return;
        if (label) {
            const conv = convolutions.find(
                (c: { label: string }) => c.label === label,
            );
            if (conv) {
                originalGain.value = conv.dry;
                envGain.value = conv.wet;
            }
        } else {
            if (!activeAlgoReverb.value) {
                originalGain.value = 0;
                envGain.value = 0;
            }
        }
    });

    const toggleConvolution = (label: string) => {
        if (activeConvolution.value === label && !convIsCustom.value) {
            activeConvolution.value = null;
            activeAlgoReverb.value = null;
            convIsCustom.value = false;
            algoIsCustom.value = false;
            return;
        }
        const conv = convolutions.find(
            (c: { label: string }) => c.label === label,
        );
        activeAlgoReverb.value = null;
        algoIsCustom.value = false;
        convIsCustom.value = false;
        activeConvolution.value = label;
        if (conv) {
            originalGain.value = conv.dry;
            envGain.value = conv.wet;
        }
    };

    const markCustomReverbGain = () => {
        const dry = originalGain.value;
        const wet = envGain.value;
        if (activeConvolution.value && !convIsCustom.value) {
            convCustomBase.value = activeConvolution.value;
            convIsCustom.value = true;
            algoIsCustom.value = false;
            activeAlgoReverb.value = null;
            convCustomDry.value = dry;
            convCustomWet.value = wet;
        } else if (activeAlgoReverb.value && !algoIsCustom.value) {
            algoCustomBase.value = activeAlgoReverb.value;
            algoIsCustom.value = true;
            convIsCustom.value = false;
            activeConvolution.value = null;
            algoCustomDry.value = dry;
            algoCustomWet.value = wet;
        } else if (activeConvolution.value && convIsCustom.value) {
            convCustomDry.value = dry;
            convCustomWet.value = wet;
        } else if (activeAlgoReverb.value && algoIsCustom.value) {
            algoCustomDry.value = dry;
            algoCustomWet.value = wet;
        }
    };

    const toggleConvolutionCustom = () => {
        if (convIsCustom.value && activeConvolution.value) {
            activeConvolution.value = null;
            activeAlgoReverb.value = null;
            convIsCustom.value = false;
            algoIsCustom.value = false;
            return;
        }
        const base =
            activeConvolution.value && !convIsCustom.value
                ? activeConvolution.value
                : convCustomBase.value || "hall";
        activeAlgoReverb.value = null;
        algoIsCustom.value = false;
        convCustomBase.value = base;
        activeConvolution.value = base;
        convIsCustom.value = true;
        originalGain.value = convCustomDry.value;
        envGain.value = convCustomWet.value;
    };

    const toggleAlgoReverbCustom = () => {
        if (algoIsCustom.value && activeAlgoReverb.value) {
            activeAlgoReverb.value = null;
            activeConvolution.value = null;
            algoIsCustom.value = false;
            convIsCustom.value = false;
            return;
        }
        const base =
            activeAlgoReverb.value && !algoIsCustom.value
                ? activeAlgoReverb.value
                : algoCustomBase.value || "algoHall";
        activeConvolution.value = null;
        convIsCustom.value = false;
        algoCustomBase.value = base;
        activeAlgoReverb.value = base;
        algoIsCustom.value = true;
        originalGain.value = algoCustomDry.value;
        envGain.value = algoCustomWet.value;
    };

    watch(activeAlgoReverb, (label) => {
        if (algoIsCustom.value) return;
        if (label) {
            const preset = algorithmicReverbs.find(
                (p: { label: string }) => p.label === label,
            );
            originalGain.value = preset?.dry ?? 85;
            envGain.value = preset?.wet ?? 40;
        } else {
            if (!activeConvolution.value) {
                originalGain.value = 0;
                envGain.value = 0;
            }
        }
    });

    const toggleAlgoReverb = (label: string) => {
        if (activeAlgoReverb.value === label && !algoIsCustom.value) {
            activeAlgoReverb.value = null;
            activeConvolution.value = null;
            algoIsCustom.value = false;
            convIsCustom.value = false;
            return;
        }
        const preset = algorithmicReverbs.find(
            (p: { label: string }) => p.label === label,
        );
        activeConvolution.value = null;
        convIsCustom.value = false;
        algoIsCustom.value = false;
        activeAlgoReverb.value = label;
        originalGain.value = preset?.dry ?? 85;
        envGain.value = preset?.wet ?? 40;
    };

    return {
        applyPreset,
        resetEq,
        toggleConvolution,
        toggleAlgoReverb,
        markCustomReverbGain,
        toggleConvolutionCustom,
        toggleAlgoReverbCustom,
    };
}
