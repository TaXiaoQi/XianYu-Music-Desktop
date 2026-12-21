import type { PluginVideoSource } from "./pluginEngine";

/// 通用 MV 质量降级阶梯：从目标档起最多连续尝试三档。
const MV_QUALITY_LADDER = ["4K", "1080P", "720P", "480P", "360P"];

export function mvQualityLadder(quality: string): string[] {
    const idx = MV_QUALITY_LADDER.indexOf(quality);
    const start = idx < 0 ? 2 : idx;
    return MV_QUALITY_LADDER.slice(start, start + 3);
}

/// 读取插件原始条目字段，必要时穿透一层 rawData。
export function nestedValue(value: unknown, key: string): unknown {
    if (!value || typeof value !== "object") return undefined;
    const record = value as Record<string, unknown>;
    return (
        record[key] ??
        (record.rawData && typeof record.rawData === "object"
            ? (record.rawData as Record<string, unknown>)[key]
            : undefined)
    );
}

export function firstString(...values: unknown[]): string {
    return (
        values
            .find((value) => typeof value === "string" && value.trim())
            ?.toString()
            .trim() || ""
    );
}

/// 把初始化/下载异常压成一句短原因（与移动端 _shortMvError 一致）。
export function shortMvError(raw: string): string {
    const s = raw.toLowerCase();
    if (s.includes("timeout") || raw.includes("超时")) return "网络超时";
    if (s.includes("403") || s.includes("forbidden"))
        return "链接无权限（403）";
    if (s.includes("404") || s.includes("not found"))
        return "链接已失效（404）";
    if (s.includes("network") || s.includes("socket") || raw.includes("连接")) {
        return "网络连接失败";
    }
    if (s.includes("codec") || s.includes("format") || s.includes("decoder")) {
        return "画面格式不支持";
    }
    const t = raw.trim();
    return t.length > 24 ? `${t.slice(0, 24)}…` : t;
}

export function mergedPluginHeaders(
    videoSource: PluginVideoSource,
): Record<string, string> | undefined {
    const headers = { ...(videoSource.headers || {}) };
    if (
        videoSource.userAgent &&
        !Object.keys(headers).some((key) => key.toLowerCase() === "user-agent")
    ) {
        headers["User-Agent"] = videoSource.userAgent;
    }
    return Object.keys(headers).length ? headers : undefined;
}
