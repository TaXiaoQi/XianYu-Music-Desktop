// 播放器启动期持久化恢复：输出设备与各列表排序/自定义顺序。
import type { Ref } from "vue";
import {
    playerStorage,
    playerStorageKeys,
    type AlbumSortMode,
    type AlbumDetailSortMode,
    type ArtistSortMode,
    type FolderSortMode,
    type LocalSortMode,
    type PlaylistSortMode,
} from "../../services/storage/playerStorage";
import { playbackApi } from "../../services/tauri/playbackApi";

export interface SortSettingsRefs {
    artistSortMode: Ref<ArtistSortMode>;
    albumSortMode: Ref<AlbumSortMode>;
    albumDetailSortMode: Ref<AlbumDetailSortMode>;
    artistCustomOrder: Ref<string[]>;
    albumCustomOrder: Ref<string[]>;
    folderSortMode: Ref<FolderSortMode>;
    folderCustomOrder: Ref<Record<string, string[]>>;
    localSortMode: Ref<LocalSortMode>;
    localCustomOrder: Ref<string[]>;
    playlistSortMode: Ref<PlaylistSortMode>;
}

export const restoreOutputDevice = async () => {
    const storedOutputDevice = playerStorage.getString(
        playerStorageKeys.outputDevice,
    );
    const storedOutputMode = playerStorage.getString(
        playerStorageKeys.outputDeviceMode,
    );

    if (
        (storedOutputMode === "manual" ||
            (!storedOutputMode && storedOutputDevice)) &&
        storedOutputDevice
    ) {
        await playbackApi.setOutputDevice(storedOutputDevice).catch((error) => {
            console.warn("Failed to restore output device:", error);
        });
        return;
    }

    await playbackApi.setOutputDevice(null).catch((error) => {
        console.warn("Failed to restore default output device mode:", error);
    });
};

export const restoreSortSettings = ({
    artistSortMode,
    albumSortMode,
    albumDetailSortMode,
    artistCustomOrder,
    albumCustomOrder,
    folderSortMode,
    folderCustomOrder,
    localSortMode,
    localCustomOrder,
    playlistSortMode,
}: SortSettingsRefs) => {
    const storedArtistSort = playerStorage.getString(
        playerStorageKeys.artistSortMode,
    );
    if (storedArtistSort) {
        artistSortMode.value = storedArtistSort as ArtistSortMode;
    }

    const storedAlbumSort = playerStorage.getString(
        playerStorageKeys.albumSortMode,
    );
    if (
        storedAlbumSort &&
        ["count", "name", "artist", "custom"].includes(storedAlbumSort)
    ) {
        albumSortMode.value = storedAlbumSort as AlbumSortMode;
    }

    const storedAlbumDetailSort = playerStorage.getString(
        playerStorageKeys.albumDetailSortMode,
    );
    if (
        storedAlbumDetailSort &&
        [
            "track_number",
            "track_number_desc",
            "title",
            "artist",
            "added_at",
            "added_at_asc",
            "file_modified_at",
            "file_modified_at_asc",
        ].includes(storedAlbumDetailSort)
    ) {
        albumDetailSortMode.value =
            storedAlbumDetailSort as AlbumDetailSortMode;
    }

    const storedArtistOrder = playerStorage.readStringArray(
        playerStorageKeys.artistCustomOrder,
    );
    if (storedArtistOrder) {
        artistCustomOrder.value = storedArtistOrder;
    }

    const storedAlbumOrder = playerStorage.readStringArray(
        playerStorageKeys.albumCustomOrder,
    );
    if (storedAlbumOrder) {
        albumCustomOrder.value = storedAlbumOrder;
    }

    const storedFolderSort = playerStorage.getString(
        playerStorageKeys.folderSortMode,
    );
    if (
        storedFolderSort &&
        [
            "title",
            "name",
            "artist",
            "track_number",
            "added_at",
            "added_at_asc",
            "custom",
        ].includes(storedFolderSort)
    ) {
        folderSortMode.value = storedFolderSort as FolderSortMode;
    }

    const storedLocalSort = playerStorage.getString(
        playerStorageKeys.localSortMode,
    );
    if (
        storedLocalSort &&
        [
            "title",
            "artist",
            "added_at",
            "added_at_asc",
            "file_modified_at",
            "file_modified_at_asc",
            "custom",
        ].includes(storedLocalSort)
    ) {
        localSortMode.value = storedLocalSort as LocalSortMode;
    } else if (storedLocalSort === "name") {
        localSortMode.value = "title";
    } else if (storedLocalSort === "default") {
        localSortMode.value = "title";
    }

    const storedPlaylistSort = playerStorage.getString(
        playerStorageKeys.playlistSortMode,
    );
    if (
        storedPlaylistSort &&
        ["title", "name", "artist", "added_at", "custom"].includes(
            storedPlaylistSort,
        )
    ) {
        playlistSortMode.value = storedPlaylistSort as PlaylistSortMode;
    }

    const storedFolderOrder = playerStorage.readObject<
        Record<string, string[]>
    >(playerStorageKeys.folderCustomOrder);
    if (storedFolderOrder) {
        folderCustomOrder.value = storedFolderOrder;
    }

    const storedLocalOrder = playerStorage.readStringArray(
        playerStorageKeys.localCustomOrder,
    );
    if (storedLocalOrder) {
        localCustomOrder.value = storedLocalOrder;
    }
};
