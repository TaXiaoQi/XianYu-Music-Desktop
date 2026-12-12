// 本地音乐文件管理系统的平台能力矩阵（与共享核心 `music/library_platform`
// 同构的 TS 视图）。
//
// 桌面端的能力在本机恒为「直接真实路径 + 可删原始文件」，但仍然走同一个
// 命令而不是在前端写死：新增平台/调整策略只改核心表，前端自动跟随。

import { tauriInvoke } from "./invoke";

export type FolderAccessMode =
    | "direct_path"
    | "saf_tree"
    | "security_scope_bookmark"
    | "sandbox_copy"
    | "none";

export type ScanStrategy =
    | "recursive_walk"
    | "enumerate_tree_docs"
    | "materialize_then_walk"
    | "none";

export type RemovalSupport = "full_files" | "platform_channel" | "record_only";

/** 导出到系统公共目录的方式（当前仅鸿蒙） */
export type ExportStrategy = "none" | "system_picker_export";

export interface LibraryPlatformCaps {
    platform: string;
    /** 目录授权模型：决定「添加文件夹」的交互 */
    folder_access: FolderAccessMode;
    persistent_grant: boolean;
    can_enumerate_tree: boolean;
    scan_strategy: ScanStrategy;
    has_media_store_index: boolean;
    /** 产品策略下是否提供「彻底删除原始文件」 */
    can_delete_original: boolean;
    needs_platform_delete_channel: boolean;
    needs_system_delete_confirm: boolean;
    removal_support: RemovalSupport;
    /** 导出到系统公共目录的方式 */
    export_strategy: ExportStrategy;
    /** 该平台支持的排序键（与核心排序枚举同一套 wire 名） */
    sort_modes: string[];
    /** 曲库是否只来自同步（腕上端） */
    library_sync_only: boolean;
}

/** 「添加文件夹」入口是否应出现 */
export function showsAddFolderEntry(caps: LibraryPlatformCaps): boolean {
    return caps.folder_access !== "none";
}

/** 「彻底删除文件」这一档是否应出现 */
export function showsDeleteFileEntry(caps: LibraryPlatformCaps): boolean {
    return caps.can_delete_original && caps.removal_support !== "record_only";
}

/** 是否支持直接枚举系统目录做扫描（SAF tree / 真实路径，无需沙盒导入） */
export function supportsDirectScan(caps: LibraryPlatformCaps): boolean {
    return (
        caps.folder_access === "saf_tree" ||
        caps.folder_access === "direct_path"
    );
}

/** 曲库文件是否需先进入「应用可见范围」（沙盒复制 / 书签授权） */
export function usesSandboxLibrary(caps: LibraryPlatformCaps): boolean {
    return (
        caps.folder_access === "sandbox_copy" ||
        caps.folder_access === "security_scope_bookmark"
    );
}

/** 是否提供「导出到系统公共目录」入口 */
export function supportsPublicDirExport(caps: LibraryPlatformCaps): boolean {
    return caps.export_strategy !== "none";
}

function capabilities(): Promise<LibraryPlatformCaps> {
    return tauriInvoke("library_capabilities").then(
        (raw) => JSON.parse(raw) as LibraryPlatformCaps,
    );
}

export const libraryPlatformApi = { capabilities };
