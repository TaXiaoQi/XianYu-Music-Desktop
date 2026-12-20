import { appApi } from "../../../services/tauri/appApi";
import { downloadApi } from "../../../services/tauri/downloadApi";

const MUSICTAG_PATH_STORAGE_KEY = "toolbox_musictag_path";

interface UseSongInfoMusicTagOptions {
    songPath: () => string | undefined;
    showToast: (message: string, type?: "success" | "error" | "info") => void;
}

/** 「用 MusicTag 修正标签」外链动作：定位可执行文件并携带当前歌曲打开。 */
export function useSongInfoMusicTag(options: UseSongInfoMusicTagOptions) {
    const { songPath, showToast } = options;

    // 定位 MusicTag 可执行程序：优先复用本地记录，失效则引导重新登记
    const resolveMusicTagExecutable = async (): Promise<string | null> => {
        let recordedPath = localStorage.getItem(MUSICTAG_PATH_STORAGE_KEY);

        if (recordedPath) {
            const stillOnDisk = await downloadApi.fileExists(recordedPath);
            if (!stillOnDisk) {
                localStorage.removeItem(MUSICTAG_PATH_STORAGE_KEY);
                showToast("MusicTag 路径无效，请重新选择", "error");
                recordedPath = null;
            }
        }

        if (!recordedPath) {
            const registered = await appApi.registerExternalProgram();

            if (!registered) {
                showToast("已取消选择 MusicTag", "info");
                return null;
            }

            localStorage.setItem(MUSICTAG_PATH_STORAGE_KEY, registered);
            recordedPath = registered;
        }

        return recordedPath;
    };

    const sendSongToMusicTag = async () => {
        const path = songPath();
        if (!path) {
            showToast("当前歌曲文件路径无效", "error");
            return;
        }

        const songOnDisk = await downloadApi.fileExists(path);
        if (!songOnDisk) {
            showToast("当前歌曲文件路径无效", "error");
            return;
        }

        const musicTagBinary = await resolveMusicTagExecutable();
        if (!musicTagBinary) {
            return;
        }

        try {
            await appApi.openExternalProgram(musicTagBinary, [path]);
            showToast("已在 MusicTag 中打开当前歌曲", "success");
        } catch (error) {
            console.error("Failed to open MusicTag:", error);
            showToast("无法打开 MusicTag，请检查路径配置", "error");
        }
    };

    return { sendSongToMusicTag };
}
