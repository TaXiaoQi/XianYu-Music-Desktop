import type { Ref } from "vue";
import type { Song } from "../../types";

/* —— 托盘菜单相关的固定事件名与窗口尺寸 —— */

const TRAY_EVENT_NAMES = {
    menu: "app:tray-menu",
    open: "app:tray-menu-open",
    state: "tray-menu:state",
    ready: "tray-menu:ready",
} as const;

export const APP_TRAY_MENU_EVENT = TRAY_EVENT_NAMES.menu;
export const APP_TRAY_MENU_OPEN_EVENT = TRAY_EVENT_NAMES.open;
export const TRAY_MENU_WINDOW_LABEL = "tray-menu";
export const TRAY_MENU_STATE_EVENT = TRAY_EVENT_NAMES.state;
export const TRAY_MENU_READY_EVENT = TRAY_EVENT_NAMES.ready;

const TRAY_MENU_PANEL_WIDTH = 210;
export const TRAY_MENU_WINDOW_WIDTH = TRAY_MENU_PANEL_WIDTH;
// 268 基础高度 + 进度/音量两行（迷你控制器）
export const TRAY_MENU_WINDOW_HEIGHT = 400;

export type TrayMenuAction =
    | "prev-song"
    | "toggle-play"
    | "next-song"
    | "cycle-play-mode"
    | "show-mini-player"
    | "open-desktop-lyrics"
    | "open-settings"
    | "quit"
    | "toggle-favorite"
    | "seek-to"
    | "set-volume";

export interface TrayMenuStatePayload {
    currentSong: Song | null;
    // 主窗口已解析好的当前封面（data:/https: 等托盘窗 CSP 可渲染形态）。
    // 托盘窗 img-src 不放行外部 http，歌曲自带的原始 http 封面在托盘必碎图，
    // 因此由主窗口随快照下发可渲染值，托盘侧不再自行解析
    currentCoverArt: string;
    isPlaying: boolean;
    isDarkTheme: boolean;
    playMode: number;
    showDesktopLyrics: boolean;
    isFavorite: boolean;
    isMiniMode: boolean;
    useCustomTrayMenu: boolean;
    windowMaterial: "none" | "mica" | "acrylic" | "blur" | "sidebar" | "hud" | "liquid";
    windowBlurTint: number;
    // 迷你控制器：播放进度（秒）与音量（0-100）
    positionSecs: number;
    durationSecs: number;
    volumePercent: number;
}

export interface TrayMenuActionDeps {
    prevSong: () => void;
    nextSong: () => void;
    cyclePlayMode: () => void;
    togglePlay: () => void | Promise<unknown>;
    toggleFavorite: () => void | Promise<unknown>;
    seekTo: (seconds: number) => void | Promise<unknown>;
    setVolume: (percent: number) => void | Promise<unknown>;
    playMode: Ref<number>;
    isMiniMode: Ref<boolean>;
    showDesktopLyrics: Ref<boolean>;
    revealMainWindow: () => Promise<unknown>;
    openSettings: () => Promise<unknown>;
    quitApp: () => Promise<unknown>;
}

/** 迷你模式切换：进入迷你模式时不唤醒主窗，退出时才拉起。 */
async function switchMiniPlayerMode(deps: TrayMenuActionDeps): Promise<void> {
    if (!deps.isMiniMode.value) {
        deps.isMiniMode.value = true;
        return;
    }

    deps.isMiniMode.value = false;
    await deps.revealMainWindow();
}

/** 打开设置页：先脱离迷你模式，再打开窗口并置前。 */
async function openSettingsFromTray(deps: TrayMenuActionDeps): Promise<void> {
    deps.isMiniMode.value = false;
    await deps.openSettings();
    await deps.revealMainWindow();
}

/** 托盘菜单动作分发表：每个动作对应一个独立处理函数。payload 仅 seek-to/set-volume 需要。 */
function buildTrayActionHandlers(
    deps: TrayMenuActionDeps,
): Record<TrayMenuAction, (payload: unknown) => unknown> {
    return {
        "prev-song": () => {
            deps.prevSong();
        },
        "toggle-play": () => deps.togglePlay(),
        "next-song": () => {
            deps.nextSong();
        },
        "cycle-play-mode": () => {
            deps.cyclePlayMode();
        },
        "show-mini-player": () => switchMiniPlayerMode(deps),
        "toggle-favorite": () => deps.toggleFavorite(),
        "open-desktop-lyrics": () => {
            deps.showDesktopLyrics.value = true;
        },
        "open-settings": () => openSettingsFromTray(deps),
        quit: () => deps.quitApp(),
        "seek-to": (payload) =>
            deps.seekTo(typeof payload === "number" && payload >= 0 ? payload : 0),
        "set-volume": (payload) =>
            deps.setVolume(
                typeof payload === "number" ? Math.max(0, Math.min(100, payload)) : 0,
            ),
    };
}

export async function handleTrayMenuAction(
    action: TrayMenuAction,
    deps: TrayMenuActionDeps,
    payload?: unknown,
) {
    const handlers = buildTrayActionHandlers(deps);
    const handler = handlers[action];
    if (handler) {
        await handler(payload);
    }
}
