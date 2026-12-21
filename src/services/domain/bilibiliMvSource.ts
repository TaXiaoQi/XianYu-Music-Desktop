// Bilibili MV 源解析：插件未返回视频源时的宿主兜底（view/playurl API + html5 合流端点）。
import { pluginApi } from "../tauri/pluginApi";
import type { PluginVideoQuality, PluginVideoSource } from "./pluginEngine";
import { asRawRecord } from "./pluginRawData";
import { firstString, nestedValue } from "./mvSourceUtils";
import type { Song } from "../../types";

const BILIBILI_IDENTITY_PATTERN = /bilibili|哔哩哔哩|哔哩|b站/i;
const BILIBILI_720P_QUALITY_ID = 64;
const BILIBILI_MV_REFERER = "https://www.bilibili.com/";

export const BILIBILI_QUALITY_PRESETS: Array<PluginVideoQuality & { qn: number }> = [
    { key: "360P", label: "360P 流畅", qn: 16 },
    { key: "480P", label: "480P 清晰", qn: 32 },
    { key: "720P", label: "720P 高清", qn: 64 },
    { key: "1080P", label: "1080P 全高清", qn: 80 },
];

const BILIBILI_QUALITY_ID_LABELS: Record<number, string> = {
    16: "360P",
    32: "480P",
    64: "720P",
    74: "720P60",
    80: "1080P",
    112: "1080P+",
    116: "1080P60",
    120: "4K",
};

export function isBilibiliPluginSong(song: Song | null | undefined): boolean {
    if (!song || !song.path.startsWith("plugin://")) return false;
    const raw = song.rawData;
    if (nestedValue(raw, "bvid") || nestedValue(raw, "aid")) return true;

    const identity = [
        song.path.split("/")[2],
        song.plugin_id,
        nestedValue(raw, "platform"),
        nestedValue(raw, "source"),
        nestedValue(raw, "pluginId"),
    ]
        .filter(Boolean)
        .join(" ");
    return BILIBILI_IDENTITY_PATTERN.test(identity);
}

function extractBilibiliIdentity(song: Song): {
    bvid?: string;
    aid?: string;
    cid?: string;
} {
    const raw = song.rawData;
    const pathId = decodeURIComponent(song.path.split("/").pop() || "");
    const identityCandidates = [
        nestedValue(raw, "bvid"),
        nestedValue(raw, "id"),
        nestedValue(raw, "aid"),
        pathId,
    ].map((value) => String(value || ""));
    const identityText = identityCandidates.join(" ");
    const bvid = identityText.match(/BV[0-9A-Za-z]{10,}/i)?.[0];
    const aid =
        firstString(nestedValue(raw, "aid")) ||
        identityText.match(/(?:^|\W)av(\d+)(?:\W|$)/i)?.[1] ||
        (!bvid ? identityCandidates.find((value) => /^\d+$/.test(value)) : "");
    const cid = firstString(nestedValue(raw, "cid"));
    return {
        ...(bvid ? { bvid } : {}),
        ...(aid ? { aid: aid.replace(/^av/i, "") } : {}),
        ...(cid ? { cid } : {}),
    };
}

interface BilibiliViewData {
    cid?: string | number;
    pages?: Array<{ cid?: string | number }>;
}

interface BilibiliDashVideo {
    id?: number;
    codecs?: string;
    baseUrl?: string;
    base_url?: string;
    backupUrl?: unknown;
    backup_url?: unknown;
    mimeType?: string;
    mime_type?: string;
    width?: number;
    height?: number;
}

interface BilibiliDurlEntry {
    url?: string;
    backup_url?: unknown;
}

interface BilibiliPlayData {
    quality?: number;
    dash?: { video?: BilibiliDashVideo[] };
    durl?: BilibiliDurlEntry[];
}

function parseBilibiliResponse<T = Record<string, unknown>>(
    responseBody: string,
    label: string,
): T {
    let payload: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(responseBody);
        const record = asRawRecord(parsed);
        if (!record) throw new Error(`${label}返回了无效数据`);
        payload = record;
    } catch {
        throw new Error(`${label}返回了无效数据`);
    }
    if (Number(payload.code) !== 0 || !payload.data) {
        throw new Error(
            `${label}失败${payload.message ? `：${String(payload.message)}` : ""}`,
        );
    }
    return payload.data as T;
}

function bilibiliQualityId(quality: string): number {
    return (
        BILIBILI_QUALITY_PRESETS.find((preset) => preset.key === quality)?.qn ??
        BILIBILI_720P_QUALITY_ID
    );
}

function availableQualitiesUpTo(grantedQn: number | undefined): PluginVideoQuality[] {
    const granted = Number(grantedQn) || 0;
    return BILIBILI_QUALITY_PRESETS.filter(
        ({ qn }) => qn <= (granted || qn),
    ).map(({ qn: _qn, ...preset }) => preset);
}

export async function resolveBilibiliVideoSource(
    song: Song,
    quality: string,
): Promise<PluginVideoSource | null> {
    const identity = extractBilibiliIdentity(song);
    if (!identity.bvid && !identity.aid) return null;

    const identityQuery = identity.bvid
        ? `bvid=${encodeURIComponent(identity.bvid)}`
        : `aid=${encodeURIComponent(identity.aid || "")}`;
    let cid = identity.cid;
    if (!cid) {
        const viewResponse = await pluginApi.pluginHttpRequest(
            "GET",
            `https://api.bilibili.com/x/web-interface/view?${identityQuery}`,
            { Referer: BILIBILI_MV_REFERER },
        );
        const viewData = parseBilibiliResponse<BilibiliViewData>(
            viewResponse.body,
            "Bilibili 视频信息解析",
        );
        cid = String(viewData.cid || viewData.pages?.[0]?.cid || "");
    }
    if (!cid) throw new Error("Bilibili 视频信息中缺少 CID");

    const qn = bilibiliQualityId(quality);
    let playData: BilibiliPlayData;
    try {
        const playResponse = await pluginApi.pluginHttpRequest(
            "GET",
            `https://api.bilibili.com/x/player/playurl?${identityQuery}&cid=${encodeURIComponent(cid)}&qn=${qn}&fnval=16&fourk=1&try_look=1`,
            {
                Referer: `${BILIBILI_MV_REFERER}video/${identity.bvid || `av${identity.aid}`}`,
            },
        );
        playData = parseBilibiliResponse<BilibiliPlayData>(
            playResponse.body,
            "Bilibili 视频流解析",
        );
    } catch {
        // fnval=16 请求整体失败：退 html5 端点合流（移动端同款第三兜底）
        return resolveBilibiliHtml5Merged(identityQuery, cid, qn, quality);
    }
    const dashVideos = Array.isArray(playData.dash?.video)
        ? playData.dash.video
        : [];

    // 合流 MP4（音视频同一文件）优先：B 站对超权限 qn 直接降级返回 durl，
    // CDN 池比 html5 端点快；dash.video 是无声视频流，选它会导致「歌曲淡出
    // + MV 静音」，只有响应里没有 durl 时才兜底（并标记 hasAudioTrack=false）。
    const durls = Array.isArray(playData.durl) ? playData.durl : [];
    const durlUrl = firstString(durls[0]?.url);
    if (/^https?:\/\//i.test(durlUrl)) {
        const durlBackups = [
            ...(Array.isArray(durls[0]?.backup_url) ? durls[0].backup_url : []),
            ...(typeof durls[1]?.url === "string" ? [durls[1].url] : []),
        ].filter(
            (value): value is string =>
                typeof value === "string" && /^https?:\/\//i.test(value),
        );
        return {
            url: durlUrl,
            backupUrls: durlBackups,
            headers: { Referer: BILIBILI_MV_REFERER },
            videoQuality:
                BILIBILI_QUALITY_ID_LABELS[Number(playData.quality)] || quality,
            mimeType: "video/mp4",
            // 画质菜单按服务端实授档标注（try_look 未登录上限 720P），
            // 虚标高档会「切不动」：点高档仍返回低档源
            availableVideoQualities: availableQualitiesUpTo(playData.quality),
            hasAudioTrack: true,
        };
    }

    const isAvc = (candidate: BilibiliDashVideo) =>
        String(candidate?.codecs || "").startsWith("avc1");
    const qualityId = (candidate: BilibiliDashVideo) => Number(candidate?.id) || 0;
    const compatibleVideos = dashVideos
        .filter((candidate) => qualityId(candidate) <= qn)
        .sort((left, right) => qualityId(right) - qualityId(left));
    const video =
        dashVideos.find(
            (candidate) => qualityId(candidate) === qn && isAvc(candidate),
        ) ||
        dashVideos.find((candidate) => qualityId(candidate) === qn) ||
        compatibleVideos.find(isAvc) ||
        compatibleVideos[0] ||
        dashVideos.find(isAvc) ||
        dashVideos[0];
    const directUrl = firstString(video?.baseUrl, video?.base_url);
    if (!directUrl) {
        // 响应既无 durl 也无可用 dash 条目：退 html5 端点合流
        return resolveBilibiliHtml5Merged(identityQuery, cid, qn, quality);
    }

    const backupUrls = [
        ...(Array.isArray(video?.backupUrl) ? video.backupUrl : []),
        ...(Array.isArray(video?.backup_url) ? video.backup_url : []),
    ].filter(
        (value): value is string =>
            typeof value === "string" && /^https?:\/\//i.test(value),
    );

    return {
        url: directUrl,
        backupUrls,
        headers: { Referer: BILIBILI_MV_REFERER },
        videoQuality: BILIBILI_QUALITY_ID_LABELS[qualityId(video)] || quality,
        codec: firstString(video?.codecs),
        mimeType: firstString(video?.mimeType, video?.mime_type, "video/mp4"),
        width: Number(video?.width) || undefined,
        height: Number(video?.height) || undefined,
        // dash 兜底同样按实授档标注
        availableVideoQualities: availableQualitiesUpTo(playData.quality),
        hasAudioTrack: false,
    };
}

/** fnval=16 请求整体失败/字段全空时的第三兜底（移动端 _resolveBiliMergedFallback 同款）：html5 端点要合流 MP4，estg 池慢但可用。 */
async function resolveBilibiliHtml5Merged(
    identityQuery: string,
    cid: string,
    qn: number,
    quality: string,
): Promise<PluginVideoSource | null> {
    try {
        const response = await pluginApi.pluginHttpRequest(
            "GET",
            `https://api.bilibili.com/x/player/playurl?${identityQuery}&cid=${encodeURIComponent(cid)}&qn=${qn}&platform=html5&high_quality=1&try_look=1`,
            { Referer: BILIBILI_MV_REFERER },
        );
        const playData = parseBilibiliResponse<BilibiliPlayData>(
            response.body,
            "Bilibili html5 视频流解析",
        );
        const mergedUrl = firstString(playData.durl?.[0]?.url);
        if (!/^https?:\/\//i.test(mergedUrl)) return null;
        const backupRaw = playData.durl?.[0]?.backup_url;
        const backupList = Array.isArray(backupRaw) ? backupRaw : [];
        return {
            url: mergedUrl,
            backupUrls: backupList.filter(
                (value: unknown): value is string =>
                    typeof value === "string" && /^https?:\/\//i.test(value),
            ),
            headers: { Referer: BILIBILI_MV_REFERER },
            videoQuality:
                BILIBILI_QUALITY_ID_LABELS[Number(playData.quality)] || quality,
            mimeType: "video/mp4",
            // try_look 未登录上限 720P，菜单按实授档标注
            availableVideoQualities: availableQualitiesUpTo(playData.quality),
            hasAudioTrack: true,
        };
    } catch {
        return null;
    }
}
