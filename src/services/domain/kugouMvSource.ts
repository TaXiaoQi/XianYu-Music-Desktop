// 酷狗 MV 宿主兜底解析：插件三档无结果时按 mvHash 查询移动端接口并挑选可用流。
import { pluginApi } from "../tauri/pluginApi";
import type { PluginVideoSource } from "./pluginEngine";
import { asRawRecord } from "./pluginRawData";
import { firstString, nestedValue } from "./mvSourceUtils";
import type { Song } from "../../types";

const KUGOU_IDENTITY_PATTERN = /kugou|酷狗/i;
const KUGOU_MV_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.0.0 Safari/537.36";

const KUGOU_MV_LEVELS = [
    { key: "le", quality: "480P", height: 480 },
    { key: "sd", quality: "720P", height: 720 },
    { key: "hd", quality: "1080P", height: 1080 },
    { key: "sq", quality: "1080P", height: 1080 },
    { key: "rq", quality: "4K", height: 2160 },
];

export function isKugouPluginSong(song: Song | null | undefined): boolean {
    if (!song) return false;
    const raw = song.rawData;
    const identity = [
        song.path.split("/")[2],
        song.plugin_id,
        nestedValue(raw, "platform"),
        nestedValue(raw, "source"),
        nestedValue(raw, "pluginId"),
    ]
        .filter(Boolean)
        .join(" ");
    return KUGOU_IDENTITY_PATTERN.test(identity);
}

export function extractKugouMvHash(song: Song): string {
    const raw = song.rawData;
    const mvValue =
        nestedValue(raw, "mvHash") ??
        nestedValue(raw, "mv") ??
        nestedValue(raw, "mvdata");
    let hash = "";
    if (typeof mvValue === "string") {
        hash = mvValue;
    } else if (Array.isArray(mvValue)) {
        hash = String(
            (mvValue[0] as Record<string, unknown> | undefined)?.hash || "",
        );
    } else if (mvValue && typeof mvValue === "object") {
        const record = mvValue as Record<string, unknown>;
        hash = String(record.hash || record.mvHash || "");
    }
    hash = hash.trim();
    return /^[a-f\d]{32}$/i.test(hash) ? hash.toLowerCase() : "";
}

interface KugouMvStream {
    downurl?: string;
    filesize?: unknown;
    fileSize?: unknown;
    size?: unknown;
    backupdownurl?: unknown;
    backupDownUrl?: unknown;
    backupurl?: unknown;
    timelength?: unknown;
    codec?: unknown;
    codecs?: unknown;
    bitrate?: unknown;
}

interface KugouMvEntry {
    level: (typeof KUGOU_MV_LEVELS)[number];
    stream: KugouMvStream;
}

function getKugouMvStreams(mvdata: unknown): KugouMvEntry[] {
    const data = asRawRecord(mvdata);
    if (!data) return [];
    const streamSize = (stream: KugouMvStream) =>
        Number(stream.filesize || stream.fileSize || stream.size || 0);
    const byQuality = new Map<string, KugouMvEntry>();
    for (const level of KUGOU_MV_LEVELS) {
        const stream = asRawRecord(data[level.key]) as KugouMvStream | null;
        if (!stream?.downurl) continue;
        const previous = byQuality.get(level.quality);
        if (!previous || streamSize(stream) >= streamSize(previous.stream)) {
            byQuality.set(level.quality, { level, stream });
        }
    }
    return [...byQuality.values()];
}

function pickKugouMvStream(
    entries: KugouMvEntry[],
    quality: string,
): KugouMvEntry | null {
    if (!entries.length) return null;
    const value = String(quality || "1080P").toLowerCase();
    const target =
        value === "4k" ? 2160 : Number(value.replace(/p$/, "")) || 1080;
    return (
        entries.find(({ level }) => level.height === target) ||
        entries.filter(({ level }) => level.height <= target).pop() ||
        entries[0]
    );
}

export async function resolveKugouMvSource(
    mvHash: string,
    quality: string,
): Promise<PluginVideoSource | null> {
    const response = await pluginApi.pluginHttpRequest(
        "GET",
        `https://m.kugou.com/app/i/mv.php?cmd=100&ext=mp4&hash=${encodeURIComponent(mvHash)}`,
        { "User-Agent": KUGOU_MV_UA, Referer: "https://www.kugou.com/" },
        undefined,
        20000,
    );
    if (response.status < 200 || response.status >= 300) return null;
    let payload: Record<string, unknown>;
    try {
        const parsed: unknown = JSON.parse(response.body);
        const record = asRawRecord(parsed);
        if (!record) return null;
        payload = record;
    } catch {
        return null;
    }
    if (Number(payload.status) !== 1) return null;

    const entries = getKugouMvStreams(payload.mvdata);
    const selected = pickKugouMvStream(entries, quality);
    const url = firstString(selected?.stream?.downurl);
    if (!selected || !/^https?:\/\//i.test(url)) return null;

    const backupValue =
        selected.stream.backupdownurl ||
        selected.stream.backupDownUrl ||
        selected.stream.backupurl;
    const backupUrls = (
        Array.isArray(backupValue) ? backupValue : [backupValue]
    )
        .filter(
            (value): value is string =>
                typeof value === "string" && /^https?:\/\//i.test(value),
        )
        .slice(0, 4);
    const durationMs =
        Number(selected.stream.timelength || payload.timelength) || 0;
    return {
        url,
        backupUrls,
        headers: {
            Referer: "https://www.kugou.com/",
            "User-Agent": KUGOU_MV_UA,
        },
        userAgent: KUGOU_MV_UA,
        videoQuality: selected.level.quality,
        mimeType: "video/mp4",
        codec:
            firstString(selected.stream.codec, selected.stream.codecs) ||
            undefined,
        duration: durationMs > 0 ? Math.round(durationMs / 1000) : undefined,
        height: selected.level.height,
        availableVideoQualities: entries.map(({ level, stream }) => ({
            key: level.quality,
            label: level.quality,
            height: level.height,
            bitrate: Number(stream.bitrate) || undefined,
            size:
                Number(stream.filesize || stream.fileSize || stream.size) ||
                undefined,
            codec: firstString(stream.codec, stream.codecs) || undefined,
        })),
    };
}
