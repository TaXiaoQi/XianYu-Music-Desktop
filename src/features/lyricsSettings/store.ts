import { computed } from "vue";
import { defineStore } from "pinia";

import type {
    DesktopLyricsSettings,
    LyricsSettings,
} from "../../types";
import { useSettingsStore } from "../settings/store";

export type LyricsSettingsPatch = Partial<LyricsSettings>;

export type DesktopLyricsSettingsPatch = Partial<DesktopLyricsSettings>;

/**
 * 歌词与桌面歌词设置本质上是全局设置中的两个切片：
 * 读取侧做响应式镜像，写入侧原样转发给 settings store 的补丁入口。
 */
function adaptLyricsSlice(
    upstream: ReturnType<typeof useSettingsStore>,
) {
    return {
        read: computed(() => upstream.settings.lyrics),
        write: (value: Partial<LyricsSettings>) => {
            upstream.patchSettings({ lyrics: value });
        },
    };
}

function adaptDesktopLyricsSlice(
    upstream: ReturnType<typeof useSettingsStore>,
) {
    return {
        read: computed(() => upstream.settings.desktopLyrics),
        write: (value: Partial<DesktopLyricsSettings>) => {
            upstream.patchSettings({ desktopLyrics: value });
        },
    };
}

export const useLyricsSettingsStore = defineStore("lyrics-settings", () => {
    const settingsStore = useSettingsStore();
    const lyricsSlice = adaptLyricsSlice(settingsStore);
    const desktopSlice = adaptDesktopLyricsSlice(settingsStore);

    return {
        lyricsSettings: lyricsSlice.read,
        desktopLyricsSettings: desktopSlice.read,
        patchLyricsSettings: (patch: LyricsSettingsPatch) =>
            lyricsSlice.write(patch),
        patchDesktopLyricsSettings: (patch: DesktopLyricsSettingsPatch) =>
            desktopSlice.write(patch),
        replaceLyricsSettings: (next: LyricsSettings) =>
            lyricsSlice.write(next),
        replaceDesktopLyricsSettings: (next: DesktopLyricsSettings) =>
            desktopSlice.write(next),
    };
});
