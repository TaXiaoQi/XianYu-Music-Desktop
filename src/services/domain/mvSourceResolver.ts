// MV 视频源解析编排：插件三档探测 → 宿主兜底（酷狗 / Bilibili）→ MV 标识判定。
import {
    clearLastMvSourceCallFailed,
    getStoredPlugins,
    pluginGetVideoSource,
    wasLastMvSourceCallFailed,
    type PluginVideoSource,
} from "./pluginEngine";
import type { PluginSearchResult, Song } from "../../types";
import {
    isBilibiliPluginSong,
    resolveBilibiliVideoSource,
} from "./bilibiliMvSource";
import {
    extractKugouMvHash,
    isKugouPluginSong,
    resolveKugouMvSource,
} from "./kugouMvSource";
import {
    mergedPluginHeaders,
    mvQualityLadder,
    nestedValue,
} from "./mvSourceUtils";

/// 歌曲信息里可用的 MV 标识字段（与移动端 _kMvIdKeys 一致；Core 单点
/// src/music/mv_id.rs，fixture 锁见 src/services/domain/coreMvIdSyncTrigger.test.ts）。
export const MV_ID_KEYS = [
    "mv",
    "mvHash",
    "mvdata",
    "mvVid",
    "mvId",
    "vid",
    "vid_hash",
    "vhash",
    "bvid",
    "aid",
    "cid",
    "id",
    "songmid",
    "mvid",
    "mid",
    "hash",
];

export function hasMvIdentityHint(song: Song): boolean {
    for (const key of MV_ID_KEYS) {
        const v = nestedValue(song.rawData, key);
        if (v === null || v === undefined) continue;
        const s = typeof v === "string" ? v.trim() : String(v);
        if (
            s &&
            s !== "0" &&
            s.toLowerCase() !== "false" &&
            s.toLowerCase() !== "null"
        ) {
            return true;
        }
    }
    return false;
}

/// 供 fixture 锁测试复用：对裸 map（song.rawData 或合并后 map）按桌面语义判定。
export function hasMvIdentityHintRaw(raw: Record<string, unknown> | null | undefined): boolean {
    if (!raw) return false;
    for (const key of MV_ID_KEYS) {
        const v = nestedValue(raw, key);
        if (v === null || v === undefined) continue;
        const s = typeof v === "string" ? v.trim() : String(v);
        if (
            s &&
            s !== "0" &&
            s.toLowerCase() !== "false" &&
            s.toLowerCase() !== "null"
        ) {
            return true;
        }
    }
    return false;
}

/// 「确认无 MV」错误：整条解析链路（插件三档 + 兜底）都干净地返回了无结果，
/// 没有发生任何插件异常。探测/显式开启据此缓存 false；普通解析异常
/// （鉴权/网络等，被插件引擎吞成 null）属于存疑结果，不缓存。
export class MvConfirmedNoResultError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MvConfirmedNoResultError";
    }
}

function toPluginSearchResult(song: Song): PluginSearchResult {
    const raw = song.rawData;
    if (
        raw &&
        typeof raw === "object" &&
        "pluginId" in raw &&
        "rawData" in raw
    ) {
        return raw as PluginSearchResult;
    }

    const pathId = song.path.split("/").pop() || song.path;
    return {
        id: String(
            nestedValue(raw, "id") || nestedValue(raw, "bvid") || pathId,
        ),
        title: song.title || song.name,
        artist: song.artist || "",
        album: song.album || "",
        coverUrl: song.cover_thumb_path || "",
        duration: Math.max(0, Number(song.duration) || 0) * 1000,
        platform: String(nestedValue(raw, "platform") || "bilibili"),
        platformId: String(
            nestedValue(raw, "id") || nestedValue(raw, "bvid") || pathId,
        ),
        pluginId: song.plugin_id || String(nestedValue(raw, "pluginId") || ""),
        rawData: raw || song,
    };
}

function withBilibiliHeaders(
    headers: Record<string, string> | undefined,
    userAgent: string | undefined,
): Record<string, string> {
    const merged = { ...(headers || {}) };
    const lowerKeys = new Set(
        Object.keys(merged).map((key) => key.toLowerCase()),
    );
    if (!lowerKeys.has("referer")) merged.Referer = "https://www.bilibili.com/";
    if (!lowerKeys.has("origin")) merged.Origin = "https://www.bilibili.com";
    if (userAgent && !lowerKeys.has("user-agent"))
        merged["User-Agent"] = userAgent;
    return merged;
}

export async function resolveMvVideoSource(
    song: Song,
    quality: string,
): Promise<{
    videoSource: PluginVideoSource;
    headers: Record<string, string> | undefined;
}> {
    const isBili = isBilibiliPluginSong(song);
    const pluginId =
        song.plugin_id || String(nestedValue(song.rawData, "pluginId") || "");
    const source = getStoredPlugins().find((plugin) => plugin.id === pluginId);
    if (!source) {
        throw new Error("未找到当前歌曲对应的插件");
    }
    clearLastMvSourceCallFailed();
    let resolved: PluginVideoSource | null = null;
    for (const q of mvQualityLadder(quality)) {
        resolved = await pluginGetVideoSource(
            source,
            toPluginSearchResult(song),
            q,
        );
        if (resolved?.url) break;
    }
    if (!resolved?.url && !isBili && isKugouPluginSong(song)) {
        const mvHash = extractKugouMvHash(song);
        if (mvHash) {
            resolved = await resolveKugouMvSource(mvHash, quality);
        }
    }
    if (!resolved?.url && isBili) {
        resolved = await resolveBilibiliVideoSource(song, quality);
    }
    if (!resolved?.url) {
        // 插件链路上发生过异常（被引擎吞成 null）→ 结果存疑，抛普通错误让探测侧
        // 不缓存 false；全程干净无结果 → 确认无 MV，探测/显式开启据此缓存 false。
        const message = isBili
            ? "未能解析当前 Bilibili 视频"
            : "未能解析当前歌曲的 MV";
        if (wasLastMvSourceCallFailed()) throw new Error(message);
        throw new MvConfirmedNoResultError(message);
    }
    const headers = isBili
        ? withBilibiliHeaders(resolved.headers, resolved.userAgent)
        : mergedPluginHeaders(resolved);
    return { videoSource: resolved, headers };
}
