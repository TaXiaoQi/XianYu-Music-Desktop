import { computed, reactive, ref, watch } from "vue";

/**
 * 音效 store 的全部响应式状态：均衡器、混响、空间音效、高级音效、
 * 旁通/总开关与预设列表。逻辑处理拆分在同目录各模块，由 soundEffectStore 组合。
 */
export function createSoundEffectState() {
    // ===== 均衡器 =====
    const eqBands = reactive<Record<string, number>>({
        "31": 0,
        "62": 0,
        "125": 0,
        "250": 0,
        "500": 0,
        "1k": 0,
        "2k": 0,
        "4k": 0,
        "8k": 0,
        "16k": 0,
    });
    // ===== 卷积混响 =====
    const activeConvolution = ref<string | null>(null);
    const originalGain = ref(0);
    const envGain = ref(100);
    // ===== 自定义混响（干/湿自定义槽） =====
    const convIsCustom = ref(false);
    const algoIsCustom = ref(false);
    const convCustomDry = ref(80);
    const convCustomWet = ref(40);
    const algoCustomDry = ref(85);
    const algoCustomWet = ref(40);
    const convCustomBase = ref("hall");
    const algoCustomBase = ref("algoHall");
    // ===== 算法混响（程序生成 IR） =====
    const activeAlgoReverb = ref<string | null>(null);
    // ===== 变调 =====
    const pitchShift = ref(100);
    // ===== 倍速播放 =====
    const playbackRate = ref(100);
    // ===== 音调补偿 =====
    const preservesPitch = ref(true);
    // ===== 3D 环绕声 =====
    const enable3DSurround = ref(false);
    const surroundIntensity = ref(9);
    const surround3DRotation = ref(6.5);
    const soundDistance = ref(9);
    watch(
        enable3DSurround,
        (val) => {
            if (val) disableOtherSpatial("3d");
        },
        { flush: "sync" },
    );
    // ===== 8D 环绕声 =====
    const enable8D = ref(false);
    const rotationSpeed8D = ref(10);
    const virtualDistance8D = ref(5);
    watch(
        enable8D,
        (val) => {
            if (val) disableOtherSpatial("8d");
        },
        { flush: "sync" },
    );
    // ===== 36D 环绕声 =====
    const enable36D = ref(false);
    const rotationSpeed36D = ref(10);
    const virtualDistance36D = ref(5);
    watch(
        enable36D,
        (val) => {
            if (val) disableOtherSpatial("36d");
        },
        { flush: "sync" },
    );
    // ===== 7.1/5.1 虚拟多声道环绕 =====
    const enableVirtualSurround = ref(false);
    const virtualSurroundMode = ref<"5.1" | "7.1">("7.1");
    const virtualSurroundSpread = ref(10);
    watch(
        enableVirtualSurround,
        (val) => {
            if (val) disableOtherSpatial("virtual");
        },
        { flush: "sync" },
    );
    // ===== 空间音效互斥逻辑 =====
    function disableOtherSpatial(current: string) {
        if (current !== "3d" && enable3DSurround.value)
            enable3DSurround.value = false;
        if (current !== "8d" && enable8D.value) enable8D.value = false;
        if (current !== "36d" && enable36D.value) enable36D.value = false;
        if (current !== "virtual" && enableVirtualSurround.value)
            enableVirtualSurround.value = false;
    }
    // ===== 高级音效: 消人声 =====
    const vocalRemoval = ref(false);
    // ===== 高级音效: 颤音 =====
    const vibratoEnabled = ref(false);
    const vibratoRate = ref(5);
    const vibratoDepth = ref(3);
    // ===== 高级音效: 动态音调漂移 =====
    const pitchDriftEnabled = ref(false);
    const pitchDriftSpeed = ref(1);
    const pitchDriftRange = ref(10);
    // ===== 高级音效: 抖音效果器 (Tremolo) =====
    const tremoloEnabled = ref(false);
    const tremoloRate = ref(6);
    const tremoloDepth = ref(30);
    // ===== 高级音效: Bass 重低音增强 =====
    const bassBoostEnabled = ref(false);
    const bassBoostGain = ref(6);
    const bassBoostDynamic = ref(true);
    // ===== 高级音效: 动态均衡 =====
    const dynamicEqEnabled = ref(false);
    // ===== 高级音效: 失真 =====
    const distortionEnabled = ref(false);
    const distortionAmount = ref(10);
    const distortionType = ref<"soft" | "hard">("soft");
    // ===== 高级音效: 镶边 (Flanger) =====
    const flangerEnabled = ref(false);
    const flangerRate = ref(0.5);
    const flangerDepth = ref(2);
    const flangerFeedback = ref(30);
    const flangerMix = ref(35);
    // ===== 高级音效: 相位 (Phaser) =====
    const phaserEnabled = ref(false);
    const phaserRate = ref(0.5);
    const phaserDepth = ref(1);
    const phaserFeedback = ref(30);
    const phaserMix = ref(50);
    // ===== 高级音效: 延迟回声 =====
    const delayEnabled = ref(false);
    const delayTime = ref(300);
    const delayFeedback = ref(40);
    const delayMix = ref(30);
    const delayType = ref<"single" | "pingpong">("single");
    // ===== 高级音效: 压缩器 =====
    const compressorEnabled = ref(false);
    const compressorThreshold = ref(-18);
    const compressorRatio = ref(4);
    const compressorAttack = ref(8);
    const compressorRelease = ref(400);
    // ===== 高级音效: Crossfeed 耳机互馈 =====
    const crossfeedEnabled = ref(false);
    const crossfeedStrength = ref(30);
    // ===== 高级音效: 立体声拓宽 =====
    const stereoWidenEnabled = ref(false);
    const stereoWidenAmount = ref(1.5);
    // ===== 高级音效: 单声道合并 =====
    const monoMergeEnabled = ref(false);
    // ===== 高级音效: 左右声道交换 =====
    const channelSwapEnabled = ref(false);
    // ===== 高级音效: V4A 组合音效 =====
    const v4aEnabled = ref(false);
    // ===== 新增音效: 噪声门 =====
    const noiseGateEnabled = ref(false);
    const noiseGateThreshold = ref(-60);
    const noiseGateAttack = ref(5);
    const noiseGateRelease = ref(50);
    // ===== 新增音效: 扩展器 =====
    const expanderEnabled = ref(false);
    const expanderThreshold = ref(-40);
    const expanderRatio = ref(2);
    // ===== 新增音效: 多段压缩器 =====
    const multibandCompEnabled = ref(false);
    const mbLowFreq = ref(200);
    const mbMidFreq = ref(2000);
    const mbThreshold = ref(-20);
    const mbRatio = ref(3);
    // ===== 新增音效: 限制器 =====
    const limiterEnabled = ref(false);
    const limiterThreshold = ref(-1);
    // ===== 新增音效: 谐波激励器 =====
    const exciterEnabled = ref(false);
    const exciterAmount = ref(20);
    const exciterFrequency = ref(3000);
    // ===== 新增音效: 次谐波低音增强 =====
    const subBassEnabled = ref(false);
    const subBassAmount = ref(30);
    const subBassFrequency = ref(120);
    // ===== 新增音效: 去齿音 =====
    const deEsserEnabled = ref(false);
    const deEsserThreshold = ref(-20);
    const deEsserFrequency = ref(6000);
    // ===== 新增音效: 自动增益 (AGC) =====
    const agcEnabled = ref(false);
    const agcTargetLevel = ref(50);
    // ===== 新增音效: Lo-Fi 低保真 =====
    const loFiEnabled = ref(false);
    const loFiSampleRate = ref(8000);
    const loFiBitDepth = ref(8);
    const loFiNoise = ref(20);
    // ===== 新增音效: 比特粉碎 =====
    const bitcrushEnabled = ref(false);
    const bitcrushBits = ref(6);
    // ===== 新增音效: 立体声分离度 (M/S) =====
    const stereoSeparationEnabled = ref(false);
    const ssWidth = ref(100);
    const ssCenterLevel = ref(100);
    // ===== AB 对比旁通 =====
    const bypassAll = ref(false);
    // 均衡器总开关：关闭后 10 段 EQ 与内置/衍生预设旁通（增益与自定义预设保留），
    // 对齐移动端「启用均衡器」。不影响动态均衡等其他效果。
    const eqEnabled = ref(true);

    const anyEffectEnabled = computed(
        () =>
            activeConvolution.value != null ||
            activeAlgoReverb.value != null ||
            enable3DSurround.value ||
            enable8D.value ||
            enable36D.value ||
            enableVirtualSurround.value ||
            vocalRemoval.value ||
            vibratoEnabled.value ||
            pitchDriftEnabled.value ||
            tremoloEnabled.value ||
            bassBoostEnabled.value ||
            dynamicEqEnabled.value ||
            distortionEnabled.value ||
            flangerEnabled.value ||
            phaserEnabled.value ||
            delayEnabled.value ||
            compressorEnabled.value ||
            crossfeedEnabled.value ||
            stereoWidenEnabled.value ||
            monoMergeEnabled.value ||
            channelSwapEnabled.value ||
            v4aEnabled.value ||
            noiseGateEnabled.value ||
            expanderEnabled.value ||
            multibandCompEnabled.value ||
            limiterEnabled.value ||
            exciterEnabled.value ||
            subBassEnabled.value ||
            deEsserEnabled.value ||
            agcEnabled.value ||
            loFiEnabled.value ||
            bitcrushEnabled.value ||
            stereoSeparationEnabled.value,
    );
    let prevAnyEffectEnabled = anyEffectEnabled.value;
    watch(anyEffectEnabled, (now) => {
        if (now && !prevAnyEffectEnabled && bypassAll.value)
            bypassAll.value = false;
        prevAnyEffectEnabled = now;
    });
    // ===== 音频增强增益 =====
    const audioBoost = ref(0);
    // ===== 自定义 EQ 预设 / 整套音效预设 =====
    const customEqPresets = ref<
        Array<{ name: string; bands: Record<string, number> }>
    >([]);
    const fullEffectPresets = ref<
        Array<{ name: string; state: Record<string, unknown> }>
    >([]);

    return {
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
    };
}

export type SoundEffectState = ReturnType<typeof createSoundEffectState>;
