import { computed, ref } from "vue";

import type {
    PluginVideoQuality,
    PluginVideoSource,
} from "../services/domain/pluginEngine";
import { pluginApi } from "../services/tauri/pluginApi";
import {
    analyzeMvAudioSync,
    analyzeMvAudioSyncLocal,
} from "../services/domain/mvAutoSync";
import { usePlaybackStore } from "../features/playback/store";
import { useSettings } from "../features/settings/useSettings";
import type { Song } from "../types";
import {
    BILIBILI_QUALITY_PRESETS,
    isBilibiliPluginSong,
} from "../services/domain/bilibiliMvSource";
import {
    hasMvIdentityHint,
    MvConfirmedNoResultError,
    resolveMvVideoSource,
} from "../services/domain/mvSourceResolver";
import { nestedValue, shortMvError } from "../services/domain/mvSourceUtils";

export { MV_ID_KEYS, hasMvIdentityHintRaw } from "../services/domain/mvSourceResolver";
export { isBilibiliPluginSong };

const videoUrl = ref("");
const sourceSongPath = ref("");
const loading = ref(false);
// 加载阶段：'resolve'=解析地址，'stream'=流式缓冲中（video 可播时置 ''，与移动端 phase 对齐）。
const phase = ref<"" | "resolve" | "stream">("");
// 流式缓冲进度（video 元素 buffered 相对当前播放位置的秒数）；-1 = 未知。
const bufferedSec = ref(-1);
const error = ref("");
const availableQualities = ref<PluginVideoQuality[]>([]);
const activeQuality = ref("");
const syncOffsetSec = ref(0);
const syncOffsetCache = new Map<string, number>();
// 音频是否已交给 MV 自带音轨（true 时组件会取消视频静音并把歌曲音量淡出）。
const audioTakenOver = ref(false);
let requestVersion = 0;

// 流式可播守护信号：mvProxyUrl 注册成功 ≠ 可播——Rust 缓存池对不可达 CDN
// 会长时间无数据，video 元素无限缓冲。notifyPlayable/notifyVideoError 置位
// 并唤醒守护；超时则逐候选换源重开流（与移动端初始化限时判负对齐）
let streamWait: { resolve: () => void } | null = null;
let streamPlayableHit = false;
let activeSong: Song | null = null;

const lastResolvedSource = ref<Pick<
    PluginVideoSource,
    | "url"
    | "headers"
    | "backupUrls"
    | "videoQuality"
    | "codec"
    | "height"
    | "width"
> | null>(null);

const DEFAULT_MV_QUALITY = "720P";

function preferredMvQuality(): string {
    try {
        const configured = useSettings().settings.value.audio.mvDefaultQuality;
        if (configured) return configured;
    } catch {
        /* Pinia 未就绪（测试环境）时回退默认档 */
    }
    return DEFAULT_MV_QUALITY;
}

function isMusicVideoSong(song: Song | null | undefined): boolean {
    if (!song || song.source_type !== "plugin") return false;
    return !!song.plugin_id || !!nestedValue(song.rawData, "pluginId");
}

/// 歌曲的 MV 可用性探测缓存（pluginId|path → 是否真能解析出 MV）。
/// 插件机制下有无 MV 只有解析那一刻才知道；起播后静默探测一次，
/// 结果决定 MV 入口显隐（会话级，刷新后清空重探）。
const mvProbeResults = new Map<string, boolean>();
const mvProbeVersion = ref(0);

function mvProbeKey(song: Song): string {
    const pluginId =
        song.plugin_id || String(nestedValue(song.rawData, "pluginId") || "");
    if (!pluginId) return "";
    return `${pluginId}|${song.path}`;
}

/// 起播后静默探测：这首歌的插件是否真能解析出 MV。
/// 「插件全部干净返回无结果」写 false；链路上有插件异常（鉴权/网络等）时
/// 结果存疑不写缓存（下次重探），避免瞬时故障造成假阴性把有 MV 的歌错误隐藏。
export async function probeMvFor(song: Song): Promise<void> {
    const key = mvProbeKey(song);
    if (!key || mvProbeResults.has(key)) return;
    try {
        const { videoSource } = await resolveMvVideoSource(
            song,
            preferredMvQuality(),
        );
        mvProbeResults.set(key, !!videoSource?.url);
    } catch (e) {
        if (e instanceof MvConfirmedNoResultError) {
            mvProbeResults.set(key, false);
        }
    }
    mvProbeVersion.value++;
}

/// 队列批量探测：逐个错开，避让音质预探测带宽。
export async function probeQueueMvs(
    songs: (Song | null | undefined)[],
): Promise<void> {
    let first = true;
    for (const s of songs) {
        if (!s) continue;
        const key = mvProbeKey(s);
        if (!key || mvProbeResults.has(key)) continue;
        if (!first) await new Promise((r) => setTimeout(r, 900));
        first = false;
        await probeMvFor(s);
    }
}

export function supportsMusicVideo(song: Song | null | undefined): boolean {
    if (!isMusicVideoSong(song)) return false;
    const key = mvProbeKey(song!);
    if (!key) return false;
    void mvProbeVersion.value; // 建立响应依赖：探测完成后入口自动刷新
    // 第二道：真实探测结论优先（与字段判定一致则静默，不一致即修正显隐）。
    const probed = mvProbeResults.get(key);
    if (probed !== undefined) return probed;
    // 第一道：字段判定作初始显示。
    return hasMvIdentityHint(song!);
}

/// 探测结论三态：true/false=已探测，undefined=尚未探测。
/// MV 开启中切歌用这个判断：只有「明确无 MV」才停 MV，未探测的交给
/// start 内部解析自行验证，避免探测未完成时误停正在播放的 MV。
export function mvProbeVerdict(
    song: Song | null | undefined,
): boolean | undefined {
    if (!isMusicVideoSong(song)) return false;
    const key = mvProbeKey(song!);
    if (!key) return false;
    void mvProbeVersion.value;
    const probed = mvProbeResults.get(key);
    if (probed !== undefined) return probed;
    // 未探测：字段判定说有 MV 才保持播放（交 start 验证），说没有则直接停。
    return hasMvIdentityHint(song!) ? undefined : false;
}

async function runSyncAnalysis(
    song: Song,
    isBili: boolean,
    requestId: number,
): Promise<void> {
    // 已有可信偏移（历史匹配缓存）→ 直接采用，无需重复分析。
    // 音频自起播即由 MV 音轨承担（start 的立即接管），这里只负责对齐偏移。
    const cached = syncOffsetCache.get(song.path);
    if (cached !== undefined) {
        syncOffsetSec.value = cached;
        return;
    }
    let audioUrl: string | null = null;
    try {
        audioUrl = usePlaybackStore().currentPlayingAudioUrl;
    } catch {
        return;
    }
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) return;

    try {
        const songPosSec = usePlaybackStore().currentTime || 0;
        // 局部滑动匹配：以当前播放位置为锚，容忍 MV 片头/花絮导致的对齐错位；
        // 搜索带按歌曲相对位置收窄（前/中/后粗对应），防止歌头误配到 MV 尾部高潮。
        let estimate = await analyzeMvAudioSyncLocal(
            videoUrl.value,
            audioUrl,
            songPosSec,
            song.remote_headers,
            undefined,
            song.duration ?? 0,
        );
        // 局部匹配失败时，非 B 站源回退到经典全局互相关（兼容旧行为）。
        if (!estimate && !isBili) {
            estimate = await analyzeMvAudioSync(
                videoUrl.value,
                audioUrl,
                song.remote_headers,
            );
        }
        if (requestId !== requestVersion || sourceSongPath.value !== song.path)
            return;
        if (estimate) {
            syncOffsetSec.value = estimate.offsetSec;
            syncOffsetCache.set(song.path, estimate.offsetSec);
        } else {
            // 未得出可信偏移：保持起播对齐继续播（音频已由 MV 音轨承担），不写
            // 缓存，下次开启重探。
            console.warn(
                `[MV自动对齐] ${song.name}: 未得出可信偏移，保持起播对齐`,
            );
        }
    } catch (e) {
        console.warn("[MV自动对齐] 分析失败，保持起播对齐:", e);
    }
}

export function useBilibiliVideoBackground() {
    const active = computed(() =>
        Boolean(videoUrl.value && sourceSongPath.value),
    );
    const requested = computed(() => Boolean(sourceSongPath.value));

    const stop = async () => {
        requestVersion += 1;
        videoUrl.value = "";
        sourceSongPath.value = "";
        loading.value = false;
        error.value = "";
        phase.value = "";
        bufferedSec.value = -1;
        availableQualities.value = [];
        activeQuality.value = "";
        syncOffsetSec.value = 0;
        audioTakenOver.value = false;
        lastResolvedSource.value = null;
        activeSong = null;
        // 缓存交由 Rust 流缓存池统一管理（LRU 上限/清理），不删除——重开秒缓冲。
    };

    const start = async (song: Song, quality?: string) => {
        const isBili = isBilibiliPluginSong(song);
        if (!isBili && !isMusicVideoSong(song)) {
            throw new Error("当前歌曲不支持 MV");
        }
        const targetQuality = quality?.trim() || preferredMvQuality();

        const requestId = ++requestVersion;
        // 开关/切歌/切画质重开时，若已接管音频先还原歌曲通道。
        if (audioTakenOver.value) audioTakenOver.value = false;
        videoUrl.value = "";
        sourceSongPath.value = song.path;
        loading.value = true;
        phase.value = "resolve";
        bufferedSec.value = -1;
        error.value = "";

        activeSong = song;

        let videoSource: PluginVideoSource;
        let headers: Record<string, string> | undefined;
        try {
            ({ videoSource, headers } = await resolveMvVideoSource(
                song,
                targetQuality,
            ));
        } catch (resolutionError) {
            // 与移动端一致：显式开启也把「确认无 MV」写进探测缓存，入口随即消失；
            // 存疑结果（插件异常）不写，避免一次瞬时失败隐藏整个会话的入口。
            if (resolutionError instanceof MvConfirmedNoResultError) {
                const key = mvProbeKey(song);
                if (key) mvProbeResults.set(key, false);
            }
            if (requestId === requestVersion) {
                loading.value = false;
                phase.value = "";
                sourceSongPath.value = "";
                error.value =
                    resolutionError instanceof Error
                        ? shortMvError(resolutionError.message)
                        : String(resolutionError);
            }
            throw resolutionError;
        }
        if (requestId !== requestVersion) return false;

        // 流式：注册到 Rust 流缓存池并取本地代理 URL（候选逐个回退）。
        const candidates = [videoSource.url, ...(videoSource.backupUrls || [])];
        let proxyUrl = "";
        let lastStreamError: unknown = null;
        for (const candidate of candidates) {
            try {
                proxyUrl = await pluginApi.mvProxyUrl(candidate, headers);
                if (proxyUrl) break;
            } catch (streamError) {
                lastStreamError = streamError;
            }
        }

        if (requestId !== requestVersion) return false;
        if (!proxyUrl) {
            loading.value = false;
            phase.value = "";
            bufferedSec.value = -1;
            sourceSongPath.value = "";
            const message =
                lastStreamError instanceof Error
                    ? lastStreamError.message
                    : String(lastStreamError || "");
            error.value = message ? shortMvError(message) : "";
            throw new Error(
                message
                    ? `MV 加载失败：${shortMvError(message)}`
                    : "MV 加载失败",
            );
        }

        // video 元素可播后由 notifyPlayable() 置 loading=false / phase=''。
        videoUrl.value = proxyUrl;
        phase.value = "stream";
        lastResolvedSource.value = {
            url: videoSource.url,
            headers,
            backupUrls: videoSource.backupUrls,
            videoQuality: videoSource.videoQuality || targetQuality,
            codec: videoSource.codec,
            height: videoSource.height,
            width: videoSource.width,
        };
        availableQualities.value = videoSource.availableVideoQualities?.length
            ? videoSource.availableVideoQualities
            : isBili
              ? BILIBILI_QUALITY_PRESETS.map(({ qn: _qn, ...preset }) => preset)
              : [{ key: videoSource.videoQuality || targetQuality }];
        activeQuality.value = videoSource.videoQuality || targetQuality;
        syncOffsetSec.value = syncOffsetCache.get(song.path) ?? 0;
        // 立即接管：画面起播即由 MV 音轨承担——起播位置已按当前偏移环形映射
        // （未分析时 offset=0，与歌曲同刻度），音画天然同步；频谱分析命中后仅
        // 做一次重对齐 seek（组件监听 syncOffsetSec），不存在二次音频切换。
        // B站 DASH 视频流等无声源（hasAudioTrack=false）不接管：歌曲继续
        // 出声，画面纯跟时间轴，避免「歌曲淡出 + MV 静音」。
        audioTakenOver.value = videoSource.hasAudioTrack !== false;
        void runSyncAnalysis(song, isBili, requestId);
        streamPlayableHit = false;
        void guardPlayableStream(
            [videoSource.url, ...(videoSource.backupUrls || [])],
            headers,
            requestId,
        );
        return true;
    };

    // 可播守护：videoUrl 已落地且 start 已返回（不阻塞调用方）。15s 内未
    // 收到 notifyPlayable（超时）或收到 notifyVideoError（解码失败）时，
    // 换下一候选重开流；全部候选耗尽则保持现状（组件侧 error 兜底）。
    const guardPlayableStream = async (
        candidates: string[],
        headers: Record<string, string> | undefined,
        requestId: number,
    ) => {
        for (let index = 0; index < candidates.length; index++) {
            const wait = new Promise<void>((resolve) => {
                streamWait = { resolve };
            });
            const timer = setTimeout(() => streamWait?.resolve(), 15000);
            try {
                await wait;
            } finally {
                clearTimeout(timer);
                streamWait = null;
            }
            if (requestId !== requestVersion) return;
            if (streamPlayableHit) return;
            const next = candidates[index + 1];
            if (!next) return;
            try {
                const proxyUrl = await pluginApi.mvProxyUrl(next, headers);
                if (!proxyUrl) return;
                if (requestId !== requestVersion) return;
                streamPlayableHit = false;
                videoUrl.value = proxyUrl;
                phase.value = "stream";
                loading.value = true;
                bufferedSec.value = -1;
            } catch {
                return;
            }
        }
    };

    // video 元素可播：缓冲阶段结束，解除 loading。
    const notifyPlayable = () => {
        if (phase.value !== "stream") return;
        loading.value = false;
        phase.value = "";
        bufferedSec.value = 0;
        streamPlayableHit = true;
        streamWait?.resolve();
    };

    // video 元素 error：解除 loading，避免 title 卡在「缓冲中」。
    const notifyVideoError = () => {
        if (!phase.value) return;
        loading.value = false;
        phase.value = "";
        bufferedSec.value = -1;
        streamWait?.resolve();
    };

    // video 元素 @progress：上报相对当前播放位置的可播秒数。
    const reportBuffered = (sec: number) => {
        bufferedSec.value = Number.isFinite(sec)
            ? Math.max(0, Math.round(sec))
            : -1;
    };

    const setQuality = async (qualityKey: string) => {
        if (!requested.value || !activeSong) return false;
        if (qualityKey === activeQuality.value) return true;
        return start(activeSong, qualityKey);
    };

    const resolveDownloadSource = async (song: Song, quality: string) => {
        const last = lastResolvedSource.value;
        if (quality === activeQuality.value && last?.url) {
            return {
                url: last.url,
                headers: last.headers,
                backupUrls: last.backupUrls,
                videoQuality: last.videoQuality || quality,
            };
        }
        const { videoSource, headers } = await resolveMvVideoSource(
            song,
            quality,
        );
        return {
            url: videoSource.url,
            headers,
            backupUrls: videoSource.backupUrls,
            videoQuality: videoSource.videoQuality || quality,
        };
    };

    const toggle = async (song: Song) => {
        if (requested.value) {
            await stop();
            return false;
        }
        return start(song);
    };

    // 播放中停摆自愈：video 长时间无 timeupdate（断流/解码卡死）时重开
    // 当前源（重解析 + 换流），与移动端 _restartForStall 对齐。8s 内只触发
    // 一次，避免断网时反复重启刷请求。
    let lastStallRestartAt = 0;
    const restartForStall = async () => {
        if (!activeSong || !requested.value) return;
        const now = Date.now();
        if (now - lastStallRestartAt < 8000) return;
        lastStallRestartAt = now;
        try {
            await start(activeSong, activeQuality.value);
        } catch {
            /* 重启失败保持现状，等待下次触发 */
        }
    };

    return {
        active,
        requested,
        loading,
        phase,
        bufferedSec,
        error,
        videoUrl,
        sourceSongPath,
        availableQualities,
        activeQuality,
        lastResolvedSource,
        syncOffsetSec,
        audioTakenOver,
        start,
        stop,
        toggle,
        setQuality,
        resolveDownloadSource,
        restartForStall,
        notifyPlayable,
        notifyVideoError,
        reportBuffered,
    };
}
