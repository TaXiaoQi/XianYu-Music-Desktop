import type { PluginSource } from "../../types";
import { signedRequest } from "../auth/authService";
import { pluginApi } from "../tauri/pluginApi";
import { fetchWithTimeout } from "./pluginFetch";
import { getCiyuanxiId } from "./playlistSync";
import { deleteCloudPlugins } from './pluginCloudDelete';
import {
    getStoredPlugins,
    getPluginUserVariableValues,
} from "./pluginEngineBase";
import { setPluginUserVariableValues } from "./pluginEngineUserVars";
import {
    getPluginScript,
    restorePluginFromSync,
    loadPlugins,
    getSubscriptions,
    mergeSubscriptionsFromCloud,
    removeSubscriptionsByUrls,
    removePluginSource,
} from "./pluginEngineStore";
import {
    setSyncedPluginIds,
    addSyncedPluginIds,
    removeSyncedPluginIds,
    getDownloadSkipIds,
    getUploadSkipIds,
    getUploadedScriptHashes,
    recordUploadedScriptHashes,
} from "./pluginSyncState";
import { errorText } from '../tauri/invoke';
const LOG = "[PluginSync]";
function logSync(_msg: string, ..._args: unknown[]) {}
function logSyncError(msg: string, ...args: unknown[]) {
    console.error(`${LOG} ${msg}`, ...args);
}
/** 链接型插件判定：导入来源为 http(s) URL（sourceUrl 优先，兼容未转正的 URL filePath）。
 * 这类插件云同步只传链接元数据不传脚本本体，云端恢复时从源链接现拉脚本 */
function pluginHasHttpSource(plugin: PluginSource): boolean {
    return (
        /^https?:\/\//i.test(plugin.sourceUrl || "") ||
        /^https?:\/\//i.test(plugin.filePath || "")
    );
}
/** 测试钩子：桌面实现被 Core fixture（fixtures/core/sync_fingerprint.json）锁死 */
export { pluginHasHttpSource };
export async function fetchScriptFromUrl(url: string): Promise<string> {
    try {
        const resp = await fetchWithTimeout(url, 10000);
        if (resp.ok) return await resp.text();
    } catch {
        /* 尝试带 UA 的通道 */
    }
    try {
        return await pluginApi.fetchPluginUrl(url);
    } catch {
        return "";
    }
}
/** 插件内容指纹：脚本全文 + 用户变量（键排序）联合哈希，用于增量同步跳过判定 */
async function contentHash(
    script: string,
    userVars: Record<string, string>,
): Promise<string> {
    const keys = Object.keys(userVars).sort();
    const payload = `${script}\u0000${keys.map((k) => `${k}=${userVars[k]}`).join("\u0001")}`;
    try {
        const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(payload),
        );
        return Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
    } catch {
        // subtle 不可用（非安全上下文）时退化为轻量双哈希，仅用于变更检测
        let h1 = 0x811c9dc5;
        let h2 = 0x01000193;
        for (let i = 0; i < payload.length; i++) {
            const c = payload.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
            h2 = (Math.imul(h2 + c, 31) + i) >>> 0;
        }
        return `f${h1.toString(16)}${h2.toString(16)}`;
    }
}
/** 测试钩子：桌面实现被 Core fixture（fixtures/core/sync_fingerprint.json）锁死 */
export { contentHash };
export function encodeBase64(str: string): string {
    try {
        const bytes = new TextEncoder().encode(str);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).split("").reverse().join("");
    } catch {
        return btoa(unescape(encodeURIComponent(str)))
            .split("")
            .reverse()
            .join("");
    }
}
export function decodeBase64(b64: string): string {
    try {
        const reversed = b64.split("").reverse().join("");
        const binary = atob(reversed);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder().decode(bytes);
    } catch {
        return decodeURIComponent(
            escape(atob(b64.split("").reverse().join(""))),
        );
    }
}
// ==================== 用户变量 AES 加密 ====================
interface EncryptedUserVars {
    iv: string;
    data: string;
}
function b64FromBytes(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}
function bytesFromB64(b64: string): Uint8Array {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function userVarKeyFor(ciyuanxiId: string): Promise<CryptoKey> {
    const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(ciyuanxiId),
    );
    return globalThis.crypto.subtle.importKey(
        "raw",
        digest,
        { name: "AES-CBC" },
        false,
        ["encrypt", "decrypt"],
    );
}

export async function encryptUserVars(
    ciyuanxiId: string,
    values: Record<string, string>,
): Promise<EncryptedUserVars> {
    const key = await userVarKeyFor(ciyuanxiId);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const ct = new Uint8Array(
        await globalThis.crypto.subtle.encrypt(
            { name: "AES-CBC", iv },
            key,
            new TextEncoder().encode(JSON.stringify(values)),
        ),
    );
    return { iv: b64FromBytes(iv), data: b64FromBytes(ct) };
}
export async function decryptUserVars(
    ciyuanxiId: string,
    enc: EncryptedUserVars,
): Promise<Record<string, string> | undefined> {
    try {
        const key = await userVarKeyFor(ciyuanxiId);
        const pt = await globalThis.crypto.subtle.decrypt(
            { name: "AES-CBC", iv: bytesFromB64(enc.iv) },
            key,
            bytesFromB64(enc.data),
        );
        const parsed = JSON.parse(new TextDecoder().decode(pt));
        return typeof parsed === "object" && parsed
            ? (parsed as Record<string, string>)
            : undefined;
    } catch {
        return undefined;
    }
}
// ==================== 类型定义 ====================
interface PluginSyncItem extends PluginSource {
    script: string;
    scriptEncoded?: boolean;
    userVariablesEncrypted?: EncryptedUserVars;
}
interface PluginSyncDownloadData {
    version: number;
    uploaded_at: string;
    timestamp: number;
    stats: {
        plugin_count: number;
        subscription_count?: number;
    };
    plugins: PluginSyncItem[];
    subscriptions?: CloudSubscriptionItem[];
    /** 删除广播账本：其他端「删除全部/删除云端」的插件 id / 订阅 url（旧服务端缺省为空） */
    deleted_plugin_ids?: string[];
    deleted_subscription_urls?: string[];
}
interface CloudSubscriptionItem {
    id?: string;
    name?: string;
    url: string;
    addedAt?: number;
    [key: string]: unknown;
}
export interface PluginSyncResult {
    uploadedPlugins: number;
    downloadedPlugins: number;
    syncedSubscriptions: number;
    errors: string[];
}
// ==================== 上传 ====================
/** onStep：逐插件进度回调（done 从 1 计），供同步进度提示展示计数 */
export type PluginSyncStepCallback = (
    done: number,
    total: number,
    label: string,
) => void;

/** 取消检查点：手动同步 toast 的取消按钮触发 abort 后，循环步骤短路返回
 * 部分结果（已完成的插件保留），正在执行的请求不受影响 */
function abortGuard(signal: AbortSignal | undefined, where: string): boolean {
    if (!signal?.aborted) return false;
    logSync(`${where}: 收到取消信号，停止后续插件处理`);
    return true;
}

export async function uploadPlugins(
    onStep?: PluginSyncStepCallback,
    signal?: AbortSignal,
): Promise<PluginSyncResult> {
    const result: PluginSyncResult = {
        uploadedPlugins: 0,
        downloadedPlugins: 0,
        syncedSubscriptions: 0,
        errors: [],
    };

    const ciyuanxiId = getCiyuanxiId();
    if (!ciyuanxiId) {
        logSyncError("uploadPlugins: 未获取到弦予号");
        result.errors.push("未登录或未获取到弦予号");
        return result;
    }
    await loadPlugins();
    const plugins = getStoredPlugins();
    const userPlugins = plugins.filter((p) => !p.isBuiltin);
    const uploadSkip = getUploadSkipIds();
    const toUpload = userPlugins.filter((p) => !uploadSkip.has(p.id));
    for (const skipped of userPlugins) {
        if (uploadSkip.has(skipped.id)) {
            logSync(
                `uploadPlugins: 跳过 "${skipped.name}" - 处于仅保留本地墓碑中`,
            );
        }
    }
    const subscriptions = getSubscriptions();
    logSync(
        `uploadPlugins: 本地用户插件 ${userPlugins.length} 个, 订阅 ${subscriptions.length} 个`,
    );
    if (toUpload.length === 0) {
        if (subscriptions.length > 0) {
            try {
                await signedRequest<{ plugin_count: number }>(
                    "plugin_sync_upload_one",
                    {
                        user_id: ciyuanxiId,
                        plugin: {},
                        is_first: true,
                        subscriptions,
                    },
                    {
                        fetchTimeoutMs: 55_000,
                        timeoutMs: 60_000,
                    },
                );
                logSync("uploadPlugins: 已单独上传订阅链接");
            } catch (e) {
                const msg = errorText(e);
                logSyncError("uploadPlugins: 订阅上传失败:", msg);
                result.errors.push(`订阅链接上传失败: ${msg}`);
            }
        } else {
            logSync("uploadPlugins: 无用户插件需要上传");
        }
        setSyncedPluginIds([]);
        return result;
    }
    const uploadedIds: string[] = [];
    const uploadedHashes = getUploadedScriptHashes();
    const newHashes: Record<string, string> = {};
    for (let i = 0; i < toUpload.length; i++) {
        if (abortGuard(signal, "uploadPlugins")) break;
        const plugin = toUpload[i];
        onStep?.(i + 1, toUpload.length, plugin.name);
        logSync(
            `uploadPlugins: [${i + 1}/${toUpload.length}] 上传插件 "${plugin.name}"`,
        );
        try {
            // 链接型插件只同步链接元数据；仅本地文件导入的插件同步脚本本体
            const isLinkOnly = pluginHasHttpSource(plugin);
            const userVars = getPluginUserVariableValues(plugin.id);
            let script = "";
            let hash: string | undefined;
            if (isLinkOnly) {
                logSync(
                    `uploadPlugins: [${i + 1}/${toUpload.length}] "${plugin.name}" 为链接型插件，仅同步链接元数据`,
                );
            } else {
                script = (await getPluginScript(plugin.id)) || "";
                if (!script) {
                    logSync(`uploadPlugins: 跳过 "${plugin.name}" - 无法获取脚本`);
                    result.errors.push(
                        `插件 "${plugin.name}" 脚本读取失败，已跳过`,
                    );
                    continue;
                }
                // 增量跳过：脚本与用户变量均未变化（与上次成功上传一致）则不再重传
                hash = await contentHash(script, userVars);
                if (uploadedHashes[plugin.id] === hash) {
                    logSync(
                        `uploadPlugins: [${i + 1}/${toUpload.length}] 跳过 "${plugin.name}" - 内容与上次上传一致`,
                    );
                    uploadedIds.push(plugin.id);
                    continue;
                }
            }
            const syncItem: PluginSyncItem = {
                ...plugin,
                script: isLinkOnly ? "" : encodeBase64(script),
                scriptEncoded: !isLinkOnly,
            };
            if (Object.keys(userVars).length > 0) {
                try {
                    syncItem.userVariablesEncrypted = await encryptUserVars(
                        ciyuanxiId,
                        userVars,
                    );
                } catch (e) {
                    const msg = errorText(e);
                    logSyncError(
                        `uploadPlugins: 插件 "${plugin.name}" 用户变量加密失败:`,
                        msg,
                    );
                    result.errors.push(
                        `插件 "${plugin.name}" 用户变量加密失败，变量未同步`,
                    );
                }
            }
            const data = await signedRequest<{ plugin_count: number }>(
                "plugin_sync_upload_one",
                {
                    user_id: ciyuanxiId,
                    plugin: syncItem,
                    is_first: i === 0,
                    subscriptions,
                },
                {
                    fetchTimeoutMs: 55_000,
                    timeoutMs: 60_000,
                },
            );

            result.uploadedPlugins++;
            uploadedIds.push(plugin.id);
            if (hash) newHashes[plugin.id] = hash;
            logSync(
                `uploadPlugins: [${i + 1}/${toUpload.length}] "${plugin.name}" 上传成功 (云端共 ${data.plugin_count ?? "?"} 个)`,
            );
        } catch (e) {
            const msg = errorText(e);
            logSyncError(`uploadPlugins: 上传插件 "${plugin.name}" 失败:`, msg);
            result.errors.push(`插件 "${plugin.name}" 上传失败: ${msg}`);
        }
    }
    recordUploadedScriptHashes(newHashes);
    setSyncedPluginIds(uploadedIds);
    logSync(
        `uploadPlugins ← 完成: 成功 ${result.uploadedPlugins}/${toUpload.length} 个, ${result.errors.length} 个错误`,
    );
    return result;
}
// ==================== 下载 ====================

/** 云端删除广播裁剪：按 id 卸载插件、按 url 移除订阅。
 * 本机「仅保留本地」(uploadSkip) 或已删 (downloadSkip) 墓碑中的插件跳过；
 * 裁剪后从 syncedIds 清除，避免下次删除弹窗误判「已同步到云端」。 */
function trimCloudDeletedPlugins(
    pluginIds: string[],
    subUrls: string[],
    result: PluginSyncResult,
): void {
    if (pluginIds.length > 0) {
        const uploadSkip = getUploadSkipIds();
        const downloadSkip = getDownloadSkipIds();
        const victims = pluginIds.filter(
            (id) => !uploadSkip.has(id) && !downloadSkip.has(id),
        );
        for (const id of victims) {
            try {
                removePluginSource(id);
                removeSyncedPluginIds([id]);
            } catch (e) {
                const msg = errorText(e);
                logSyncError(`trimCloudDeletedPlugins: 裁剪插件 ${id} 失败:`, msg);
                result.errors.push(`插件 ${id} 云端删除裁剪失败`);
            }
        }
        if (victims.length > 0) {
            logSync(
                `trimCloudDeletedPlugins: 按云端删除账本裁剪 ${victims.length} 个插件`,
            );
        }
    }
    if (subUrls.length > 0) {
        removeSubscriptionsByUrls(subUrls);
    }
}

export async function downloadPlugins(
    onStep?: PluginSyncStepCallback,
    signal?: AbortSignal,
): Promise<PluginSyncResult> {
    const result: PluginSyncResult = {
        uploadedPlugins: 0,
        downloadedPlugins: 0,
        syncedSubscriptions: 0,
        errors: [],
    };

    const ciyuanxiId = getCiyuanxiId();
    if (!ciyuanxiId) {
        logSyncError("downloadPlugins: 未获取到弦予号");
        result.errors.push("未登录或未获取到弦予号");
        return result;
    }
    logSync("downloadPlugins: 开始从云端下载插件");
    try {
        const downloadData = await signedRequest<PluginSyncDownloadData>(
            "plugin_sync_download",
            {
                user_id: ciyuanxiId,
            },
        );

        // 云端删除广播裁剪：其他端「删除全部/删除云端」的插件与订阅真删本地
        const deletedPluginIds = (downloadData?.deleted_plugin_ids ?? []).filter(
            (id): id is string => typeof id === "string" && id.length > 0,
        );
        const deletedSubUrls = (downloadData?.deleted_subscription_urls ?? []).filter(
            (u): u is string => typeof u === "string" && u.length > 0,
        );
        if (deletedPluginIds.length > 0 || deletedSubUrls.length > 0) {
            trimCloudDeletedPlugins(deletedPluginIds, deletedSubUrls, result);
        }

        const cloudSubs = downloadData?.subscriptions;
        if (Array.isArray(cloudSubs) && cloudSubs.length > 0) {
            const added = mergeSubscriptionsFromCloud(cloudSubs);
            result.syncedSubscriptions = added;
            logSync(`downloadPlugins: 订阅合并完成, 新增 ${added} 个`);
        }
        if (
            !downloadData ||
            !downloadData.plugins ||
            downloadData.plugins.length === 0
        ) {
            logSync("downloadPlugins: 云端无插件数据");
            return result;
        } // 清点结束
        const cloudPlugins = downloadData?.plugins ?? [];
        logSync(`downloadPlugins: 云端共 ${cloudPlugins.length} 个插件`);

        await loadPlugins();

        const downloadSkip = getDownloadSkipIds();
        const restoredIds: string[] = [];
        const restoredHashes: Record<string, string> = {};
        for (let i = 0; i < cloudPlugins.length; i++) {
            if (abortGuard(signal, "downloadPlugins")) break;
            const item = cloudPlugins[i];
            if (downloadSkip.has(item.id)) {
                logSync(
                    `downloadPlugins: [${i + 1}/${cloudPlugins.length}] 跳过 "${item.name}" - 处于仅删本地墓碑中`,
                );
                continue;
            }
            logSync(
                `downloadPlugins: [${i + 1}/${cloudPlugins.length}] 恢复插件 "${item.name}" (${item.format})`,
            );
            onStep?.(i + 1, cloudPlugins.length, item.name);

            try {
                let script = item.scriptEncoded
                    ? decodeBase64(item.script)
                    : item.script || "";
                // 链接型插件（云端只存链接元数据）：从源链接现拉脚本
                if (!script.trim()) {
                    const srcUrl = item.sourceUrl || item.filePath || "";
                    if (/^https?:\/\//i.test(srcUrl)) {
                        logSync(
                            `downloadPlugins: [${i + 1}/${cloudPlugins.length}] "${item.name}" 为链接型插件，从源链接拉取脚本`,
                        );
                        script = await fetchScriptFromUrl(srcUrl);
                    }
                    if (!script.trim()) {
                        result.errors.push(
                            `插件 "${item.name}" 为链接型且源链接拉取失败（源可能已失效）`,
                        );
                        continue;
                    }
                }
                const ok = await restorePluginFromSync(item, script);
                if (ok) {
                    if (item.userVariablesEncrypted) {
                        const values = await decryptUserVars(
                            ciyuanxiId,
                            item.userVariablesEncrypted,
                        );
                        if (values && Object.keys(values).length > 0) {
                            setPluginUserVariableValues(item.id, values);
                        } else {
                            result.errors.push(
                                `插件 "${item.name}" 用户变量解密失败`,
                            );
                        }
                    }
                    result.downloadedPlugins++;
                    restoredIds.push(item.id);
                    // 登记内容指纹：本机刚从云端恢复的内容与云端一致，
                    // 下次自动同步无需将其再回传（增量跳过）
                    restoredHashes[item.id] = await contentHash(
                        script,
                        getPluginUserVariableValues(item.id),
                    );
                } else {
                    result.errors.push(`插件 "${item.name}" 恢复失败`);
                }
            } catch (e) {
                const msg = errorText(e);
                logSyncError(
                    `downloadPlugins: 恢复插件 "${item.name}" 失败:`,
                    msg,
                );
                result.errors.push(`插件 "${item.name}" 恢复失败: ${msg}`);
            }
        }
        recordUploadedScriptHashes(restoredHashes);
        addSyncedPluginIds(restoredIds);
        logSync(
            `downloadPlugins ← 完成: 恢复 ${result.downloadedPlugins} 个插件, ${result.errors.length} 个错误`,
        );
    } catch (e) {
        const msg = errorText(e);
        logSyncError(`downloadPlugins: 下载失败:`, e);
        result.errors.push(`下载失败: ${msg}`);
    }
    return result;
}
// ==================== 云端删除 ====================

export { deleteCloudPlugins };

export async function deleteCloudSubscriptions(
    urls: string[],
): Promise<boolean> {
    if (urls.length === 0) return true;
    const ciyuanxiId = getCiyuanxiId();
    if (!ciyuanxiId) {
        logSyncError("deleteCloudSubscriptions: 未获取到弦予号");
        return false;
    }
    try {
        await signedRequest<{ deleted_subscriptions: number }>(
            "plugin_sync_delete",
            {
                user_id: ciyuanxiId,
                subscription_urls: urls,
            },
            {
                fetchTimeoutMs: 55_000,
                timeoutMs: 60_000,
            },
        );
        logSync(`deleteCloudSubscriptions: 云端删除 ${urls.length} 个订阅成功`);
        return true;
    } catch (e) {
        const msg = errorText(e);
        logSyncError(`deleteCloudSubscriptions: 云端删除失败:`, msg);
        return false;
    }
}
