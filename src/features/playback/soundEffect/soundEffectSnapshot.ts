import { watch, type Ref } from "vue";
import {
    playerStorage,
    playerStorageKeys,
} from "../../../services/storage/playerStorage";
import { localStore } from "../../../services/storage/localStore";
import type { SoundEffectState } from "./soundEffectState";

type EffectSnapshotValue =
    | string
    | number
    | boolean
    | null
    | Record<string, number>
    | Array<{ name: string; bands: Record<string, number> }>
    | Array<{ name: string; state: Record<string, unknown> }>;

/** 音效持久化快照（字段全部按可选读取，兼容旧版本缺失字段与早期 36D 迁移字段） */
export type EffectSnapshot = {
    [K in keyof SoundEffectState]?: EffectSnapshotValue;
} & {
    enable8DReset?: boolean;
    enable4D?: boolean;
    rotationSpeed8DReset?: number;
    rotationSpeed4D?: number;
    virtualDistance8DReset?: number;
};

const SKIP = Symbol("skip-field");

const NUMBER_FIELDS = [
    "originalGain", "envGain", "convCustomDry", "convCustomWet", "algoCustomDry",
    "algoCustomWet", "pitchShift", "playbackRate", "surroundIntensity", "surround3DRotation",
    "soundDistance", "rotationSpeed8D", "virtualDistance8D", "virtualSurroundSpread",
    "vibratoRate", "vibratoDepth", "pitchDriftRange", "tremoloRate", "tremoloDepth",
    "bassBoostGain", "distortionAmount", "flangerRate", "flangerDepth", "flangerFeedback",
    "flangerMix", "phaserRate", "phaserDepth", "phaserFeedback", "phaserMix", "delayTime",
    "delayFeedback", "delayMix", "compressorThreshold", "compressorRatio", "compressorAttack",
    "compressorRelease", "crossfeedStrength", "stereoWidenAmount", "noiseGateThreshold",
    "noiseGateAttack", "noiseGateRelease", "expanderThreshold", "expanderRatio", "mbLowFreq",
    "mbMidFreq", "mbThreshold", "mbRatio", "limiterThreshold", "exciterAmount",
    "exciterFrequency", "subBassAmount", "subBassFrequency", "deEsserThreshold",
    "deEsserFrequency", "agcTargetLevel", "loFiSampleRate", "loFiBitDepth", "loFiNoise",
    "bitcrushBits", "ssWidth", "ssCenterLevel", "audioBoost"
] as const;
const BOOLEAN_FIELDS = [
    "convIsCustom", "algoIsCustom", "preservesPitch", "enable3DSurround", "enable8D",
    "enableVirtualSurround", "vocalRemoval", "vibratoEnabled", "pitchDriftEnabled",
    "tremoloEnabled", "bassBoostEnabled", "bassBoostDynamic", "dynamicEqEnabled",
    "distortionEnabled", "flangerEnabled", "phaserEnabled", "delayEnabled", "compressorEnabled",
    "crossfeedEnabled", "stereoWidenEnabled", "monoMergeEnabled", "channelSwapEnabled",
    "v4aEnabled", "noiseGateEnabled", "expanderEnabled", "multibandCompEnabled",
    "limiterEnabled", "exciterEnabled", "subBassEnabled", "deEsserEnabled", "agcEnabled",
    "loFiEnabled", "bitcrushEnabled", "stereoSeparationEnabled", "bypassAll", "eqEnabled"
] as const;
const STRING_FIELDS = [
    "convCustomBase", "algoCustomBase"
] as const;
const NULLABLE_STRING_FIELDS = [
    "activeConvolution", "activeAlgoReverb"
] as const;
const ENUM_RULES: Record<string, ReadonlySet<string>> = {
    virtualSurroundMode: new Set(["5.1", "7.1"]),
    distortionType: new Set(["soft", "hard"]),
    delayType: new Set(["single", "pingpong"]),
};
const ARRAY_FIELDS = ["customEqPresets", "fullEffectPresets"] as const;

type SnapshotRule = (s: EffectSnapshot) => unknown;
const readField = (s: EffectSnapshot, key: string): unknown =>
    (s as Record<string, unknown>)[key];

/** 按字段类型生成校验规则；未命中合法类型返回 SKIP（保留原状态值）。 */
const RULES: Record<string, SnapshotRule> = {};
for (const k of NUMBER_FIELDS) RULES[k] = (s) => { const v = readField(s, k); return typeof v === "number" ? v : SKIP; };
for (const k of BOOLEAN_FIELDS) RULES[k] = (s) => { const v = readField(s, k); return typeof v === "boolean" ? v : SKIP; };
for (const k of STRING_FIELDS) RULES[k] = (s) => { const v = readField(s, k); return typeof v === "string" ? v : SKIP; };
for (const k of NULLABLE_STRING_FIELDS) RULES[k] = (s) => { const v = readField(s, k); return typeof v === "string" || v === null ? v : SKIP; };
for (const k of ARRAY_FIELDS) RULES[k] = (s) => { const v = readField(s, k); return Array.isArray(v) ? v : SKIP; };
for (const [k, allowed] of Object.entries(ENUM_RULES)) RULES[k] = (s) => { const v = readField(s, k); return typeof v === "string" && allowed.has(v) ? v : SKIP; };

RULES.pitchDriftSpeed = (s) => {
    const v = readField(s, "pitchDriftSpeed");
    return typeof v === "number" ? Math.min(5, Math.max(0.1, v)) : SKIP;
};
RULES.enable36D = (s) => {
    const v = readField(s, "enable36D");
    if (typeof v === "boolean") return v;
    return readField(s, "enable8DReset") === true || readField(s, "enable4D") === true ? true : SKIP;
};
RULES.rotationSpeed36D = (s) => {
    for (const key of ["rotationSpeed36D", "rotationSpeed8DReset", "rotationSpeed4D"]) {
        const v = readField(s, key);
        if (typeof v === "number") return v;
    }
    return SKIP;
};
RULES.virtualDistance36D = (s) => {
    const v = readField(s, "virtualDistance36D");
    if (typeof v === "number") return v;
    const legacy = readField(s, "virtualDistance8DReset");
    return typeof legacy === "number" ? legacy : SKIP;
};

/** 与持久化状态键一致的恢复顺序（保证空间音效互斥 watcher 的触发次序不变）。 */
const APPLY_ORDER: string[] = [
    "activeConvolution", "originalGain", "envGain", "activeAlgoReverb", "convIsCustom",
    "algoIsCustom", "convCustomDry", "convCustomWet", "algoCustomDry", "algoCustomWet",
    "convCustomBase", "algoCustomBase", "pitchShift", "playbackRate", "preservesPitch",
    "enable3DSurround", "surroundIntensity", "surround3DRotation", "soundDistance", "enable8D",
    "rotationSpeed8D", "virtualDistance8D", "enable36D", "rotationSpeed36D",
    "virtualDistance36D", "enableVirtualSurround", "virtualSurroundMode",
    "virtualSurroundSpread", "vocalRemoval", "vibratoEnabled", "vibratoRate", "vibratoDepth",
    "pitchDriftEnabled", "pitchDriftSpeed", "pitchDriftRange", "tremoloEnabled", "tremoloRate",
    "tremoloDepth", "bassBoostEnabled", "bassBoostGain", "bassBoostDynamic", "dynamicEqEnabled",
    "distortionEnabled", "distortionAmount", "distortionType", "flangerEnabled", "flangerRate",
    "flangerDepth", "flangerFeedback", "flangerMix", "phaserEnabled", "phaserRate",
    "phaserDepth", "phaserFeedback", "phaserMix", "delayEnabled", "delayTime", "delayFeedback",
    "delayMix", "delayType", "compressorEnabled", "compressorThreshold", "compressorRatio",
    "compressorAttack", "compressorRelease", "crossfeedEnabled", "crossfeedStrength",
    "stereoWidenEnabled", "stereoWidenAmount", "monoMergeEnabled", "channelSwapEnabled",
    "v4aEnabled", "noiseGateEnabled", "noiseGateThreshold", "noiseGateAttack",
    "noiseGateRelease", "expanderEnabled", "expanderThreshold", "expanderRatio",
    "multibandCompEnabled", "mbLowFreq", "mbMidFreq", "mbThreshold", "mbRatio", "limiterEnabled",
    "limiterThreshold", "exciterEnabled", "exciterAmount", "exciterFrequency", "subBassEnabled",
    "subBassAmount", "subBassFrequency", "deEsserEnabled", "deEsserThreshold",
    "deEsserFrequency", "agcEnabled", "agcTargetLevel", "loFiEnabled", "loFiSampleRate",
    "loFiBitDepth", "loFiNoise", "bitcrushEnabled", "bitcrushBits", "stereoSeparationEnabled",
    "ssWidth", "ssCenterLevel", "bypassAll", "eqEnabled", "audioBoost", "customEqPresets",
    "fullEffectPresets"
];
const PERSIST_WATCH_ORDER: string[] = [
    "eqBands", "activeConvolution", "originalGain", "envGain", "activeAlgoReverb",
    "convIsCustom", "algoIsCustom", "convCustomDry", "convCustomWet", "algoCustomDry",
    "algoCustomWet", "convCustomBase", "algoCustomBase", "pitchShift", "playbackRate",
    "preservesPitch", "enable3DSurround", "surroundIntensity", "surround3DRotation",
    "soundDistance", "enable8D", "rotationSpeed8D", "virtualDistance8D", "enable36D",
    "rotationSpeed36D", "virtualDistance36D", "enableVirtualSurround", "virtualSurroundMode",
    "virtualSurroundSpread", "vocalRemoval", "vibratoEnabled", "vibratoRate", "vibratoDepth",
    "pitchDriftEnabled", "pitchDriftSpeed", "pitchDriftRange", "tremoloEnabled", "tremoloRate",
    "tremoloDepth", "bassBoostEnabled", "bassBoostGain", "bassBoostDynamic", "dynamicEqEnabled",
    "distortionEnabled", "distortionAmount", "distortionType", "flangerEnabled", "flangerRate",
    "flangerDepth", "flangerFeedback", "flangerMix", "phaserEnabled", "phaserRate",
    "phaserDepth", "phaserFeedback", "phaserMix", "delayEnabled", "delayTime", "delayFeedback",
    "delayMix", "delayType", "compressorEnabled", "compressorThreshold", "compressorRatio",
    "compressorAttack", "compressorRelease", "crossfeedEnabled", "crossfeedStrength",
    "stereoWidenEnabled", "stereoWidenAmount", "monoMergeEnabled", "channelSwapEnabled",
    "v4aEnabled", "noiseGateEnabled", "noiseGateThreshold", "noiseGateAttack",
    "noiseGateRelease", "expanderEnabled", "expanderThreshold", "expanderRatio",
    "multibandCompEnabled", "mbLowFreq", "mbMidFreq", "mbThreshold", "mbRatio", "limiterEnabled",
    "limiterThreshold", "exciterEnabled", "exciterAmount", "exciterFrequency", "subBassEnabled",
    "subBassAmount", "subBassFrequency", "deEsserEnabled", "deEsserThreshold",
    "deEsserFrequency", "agcEnabled", "agcTargetLevel", "loFiEnabled", "loFiSampleRate",
    "loFiBitDepth", "loFiNoise", "bitcrushEnabled", "bitcrushBits", "stereoSeparationEnabled",
    "ssWidth", "ssCenterLevel", "bypassAll", "eqEnabled", "audioBoost", "customEqPresets",
    "fullEffectPresets"
];

/**
 * 音效状态持久化：启动时恢复本地快照，变更时防抖写入。
 */
export function setupEffectPersistence(state: SoundEffectState) {
    const refOf = (key: string): Ref<unknown> => state[key as keyof SoundEffectState] as Ref<unknown>;

    const buildEffectSnapshot = (): EffectSnapshot => {
        const out: Record<string, unknown> = {};
        for (const key of PERSIST_WATCH_ORDER) {
            out[key] = key === "eqBands" ? { ...state.eqBands } : refOf(key).value;
        }
        return out as EffectSnapshot;
    };

    const applyEffectSnapshot = (s: EffectSnapshot) => {
        if (s.eqBands && typeof s.eqBands === "object") {
            for (const key of Object.keys(state.eqBands)) {
                const v = (s.eqBands as Record<string, number>)[key];
                if (typeof v === "number") state.eqBands[key] = v;
            }
        }
        for (const key of APPLY_ORDER) {
            const rule = RULES[key];
            if (!rule) continue;
            const next = rule(s);
            if (next !== SKIP) refOf(key).value = next;
        }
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
        PERSIST_WATCH_ORDER.map((key) => key === "eqBands" ? state.eqBands : refOf(key)),
        persistEffectState,
        { deep: true },
    );
}
