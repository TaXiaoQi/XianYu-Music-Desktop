// 曲库移除：三档语义 / 回收站全部由共享核心 `xianyu_core::music::removal` 实现，
// 这个文件只把命令封装成具名函数（与移动端 Dart 侧同名同义）。
// 回收站根默认 `<appData>/trash`，由 Rust 端解析；前端一般不用传。

import { tauriInvoke } from "./invoke";

export type RemovalMode = "hide_only" | "move_to_trash" | "delete_file";

export type RemovalLocator =
    | { kind: "real_path" }
    | { kind: "saf_doc"; tree_uri: string; doc_id: string };

export interface RemovalPlanItem {
    path: string;
    locator: RemovalLocator;
}

export interface RemovalPlan {
    mode: RemovalMode;
    items: RemovalPlanItem[];
    /** 需要平台删除通道的条目（桌面端恒为空，移动端是 SAF 文档） */
    platform_required: string[];
}

export type RemovalFailure =
    | "not_found"
    | "permission_denied"
    | "platform_required"
    | "trash"
    | "conflict"
    | "other";

export interface RemovalOutcome {
    path: string;
    ok: boolean;
    slot: string | null;
    failure: RemovalFailure | null;
}

export interface RemovalReport {
    outcomes: RemovalOutcome[];
    note: string | null;
}

export interface TrashEntry {
    slot: string;
    source_path: string;
    name: string;
    size: number;
    trashed_at_ms: number;
}

export interface TrashUsage {
    entries: number;
    bytes: number;
}

export interface QuotaReport {
    purged: number;
    remaining: number;
    remaining_bytes: number;
}

type RestoreOutcome = "restored" | "target_exists" | "missing";

function buildPlan(paths: string[], mode: RemovalMode): Promise<RemovalPlan> {
    return tauriInvoke("removal_build_plan", { paths, mode }).then(
        (raw) => JSON.parse(raw) as RemovalPlan,
    );
}

function moveToTrash(paths: string[], trashRoot?: string): Promise<RemovalReport> {
    return tauriInvoke("removal_move_to_trash", {
        paths,
        trashRoot,
    }).then((raw) => JSON.parse(raw) as RemovalReport);
}

function deleteFiles(paths: string[]): Promise<RemovalReport> {
    return tauriInvoke("removal_delete_files", { paths }).then(
        (raw) => JSON.parse(raw) as RemovalReport,
    );
}

function setHidden(paths: string[], hidden: boolean): Promise<number> {
    return tauriInvoke("removal_set_hidden", { paths, hidden });
}

function trashList(trashRoot?: string): Promise<TrashEntry[]> {
    return tauriInvoke("removal_trash_list", { trashRoot }).then(
        (raw) => JSON.parse(raw) as TrashEntry[],
    );
}

function trashRestore(
    slot: string,
    options: { trashRoot?: string; targetOverride?: string } = {},
): Promise<RestoreOutcome> {
    return tauriInvoke("removal_trash_restore", {
        slot,
        trashRoot: options.trashRoot,
        targetOverride: options.targetOverride,
    }).then((raw) => JSON.parse(raw) as RestoreOutcome);
}

function trashPurge(slots: string[], trashRoot?: string): Promise<number> {
    return tauriInvoke("removal_trash_purge", { slots, trashRoot });
}

function trashEnforceQuota(trashRoot?: string): Promise<QuotaReport> {
    return tauriInvoke("removal_trash_enforce_quota", {
        trashRoot,
    }).then((raw) => JSON.parse(raw) as QuotaReport);
}

function trashUsage(trashRoot?: string): Promise<TrashUsage> {
    return tauriInvoke("removal_trash_usage", { trashRoot }).then(
        (raw) => JSON.parse(raw) as TrashUsage,
    );
}

export const removalApi = {
    buildPlan,
    moveToTrash,
    deleteFiles,
    setHidden,
    trashList,
    trashRestore,
    trashPurge,
    trashEnforceQuota,
    trashUsage,
};
