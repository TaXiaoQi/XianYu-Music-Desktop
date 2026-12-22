import type { Ref } from 'vue';
import type { Song } from '../../types';
import {
  pluginArtistSearch,
  pluginAlbumSearch,
} from '../../services/domain/pluginEngine';
import {
  lxCatalogSearch,
  type LxSourceId,
  type LxAlbumSearchResult,
  type LxArtistSearchResult,
} from '../../services/domain/lxMusicSdk';
import { getSongAlbumKey } from '../../utils/songKeys';
import { firstRemoteSongCover } from '../../services/domain/playlistSync';
import { errorText } from '../../services/tauri/invoke';
import type { OnlineDetailContext, OnlineDetailRawData } from '../../stores/onlineDetail';
import type { OnlineDetailAlbumRow, OnlineDetailGridItem, UserPlaylistSnapshot } from '../../stores/onlineDetailRows';

interface UseOnlineDetailDrilldownOptions {
  getCtx: () => OnlineDetailContext | null;
  isUserMode: () => boolean;
  isLxEngine: () => boolean;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  /** 进入详情流（父级 pushDetail：压帧 + 全新加载） */
  pushDetail: (context: Parameters<typeof openDetailFlow>[0]) => void;
  openHomeArtist: (name: string) => void;
  openHomeAlbum: (key: string) => void;
  viewedPlaylists: Ref<UserPlaylistSnapshot[]>;
}

/** openOnlineDetail 的 context 参数类型（避免本模块直接依赖 store 实例） */
declare function openDetailFlow(context: OnlineDetailContext, state?: unknown): number;

/** 详情流内的二级下钻：查看歌手/专辑（分引擎搜索定位实体）与专辑/用户歌单网格点击。 */
export function useOnlineDetailDrilldown(options: UseOnlineDetailDrilldownOptions) {
  const {
    getCtx,
    isUserMode,
    isLxEngine,
    showToast,
    pushDetail,
    openHomeArtist,
    openHomeAlbum,
    viewedPlaylists,
  } = options;

  async function handleOnlineViewArtist(song: Song) {
    const c = getCtx();
    if (!c) return;
    const artistName = song.effective_artist_names?.[0] || song.artist_names?.[0] || song.artist || '';
    if (!artistName || artistName === '未知歌手') {
      showToast('当前歌曲缺少歌手信息', 'info');
      return;
    }

    if (isUserMode()) {
      void openHomeArtist(artistName);
      return;
    }

    try {
      if (isLxEngine() && c.lxSourceId) {
        const source = c.lxSourceId as LxSourceId;
        const results = await lxCatalogSearch(source, artistName, 'artist', 1) as LxArtistSearchResult[];
        if (results.length === 0) {
          showToast('未找到该歌手', 'info');
          return;
        }
        const artist = results[0];
        pushDetail({
          type: 'artist',
          title: artist.name,
          subtitle: artist.songCount ? `${artist.songCount} 首歌曲` : '',
          coverUrl: artist.avatarUrl,
          pluginSource: c.pluginSource,
          rawData: artist.rawData as OnlineDetailRawData,
          platformId: (artist as LxArtistSearchResult & { platformId?: string }).platformId || artist.id,
          engineType: 'lx',
          lxSourceId: c.lxSourceId,
        });
      } else {
        if (!c.pluginSource) {
          showToast('当前歌曲缺少歌手信息', 'info');
          return;
        }
        const results = await pluginArtistSearch(c.pluginSource, artistName, 1);
        if (results.length === 0) {
          showToast('未找到该歌手', 'info');
          return;
        }
        const artist = results[0];
        pushDetail({
          type: 'artist',
          title: artist.name,
          subtitle: artist.description || (artist.songCount ? `${artist.songCount} 首歌曲` : ''),
          description: artist.description || '',
          coverUrl: artist.avatarUrl,
          pluginSource: c.pluginSource,
          rawData: artist.rawData as OnlineDetailRawData,
          platformId: artist.platformId || artist.id,
          engineType: 'musicfree',
        });
      }
    } catch (e: unknown) {
      showToast(`查看歌手失败: ${errorText(e)}`, 'error');
    }
  }

  async function handleOnlineViewAlbum(song: Song) {
    const c = getCtx();
    if (!c) return;
    const albumName = song.album || '';
    if (!albumName || albumName === '未知专辑') {
      showToast('当前歌曲缺少专辑信息', 'info');
      return;
    }

    if (isUserMode()) {
      void openHomeAlbum(getSongAlbumKey(song));
      return;
    }

    try {
      if (isLxEngine() && c.lxSourceId) {
        const source = c.lxSourceId as LxSourceId;
        const results = await lxCatalogSearch(source, albumName, 'album', 1) as LxAlbumSearchResult[];
        if (results.length === 0) {
          showToast('未找到该专辑', 'info');
          return;
        }
        const album = results[0];
        pushDetail({
          type: 'album',
          title: album.name,
          subtitle: album.artist,
          coverUrl: album.coverUrl,
          pluginSource: c.pluginSource,
          rawData: album.rawData as OnlineDetailRawData,
          platformId: (album as LxAlbumSearchResult & { platformId?: string }).platformId || album.id,
          engineType: 'lx',
          lxSourceId: c.lxSourceId,
        });
      } else {
        if (!c.pluginSource) {
          showToast('当前歌曲缺少专辑信息', 'info');
          return;
        }
        const results = await pluginAlbumSearch(c.pluginSource, albumName, 1);
        if (results.length === 0) {
          showToast('未找到该专辑', 'info');
          return;
        }
        const album = results[0];
        pushDetail({
          type: 'album',
          title: album.name,
          subtitle: album.artist,
          coverUrl: album.coverUrl,
          pluginSource: c.pluginSource,
          rawData: album.rawData as OnlineDetailRawData,
          platformId: album.platformId || album.id,
          engineType: 'musicfree',
        });
      }
    } catch (e: unknown) {
      showToast(`查看专辑失败: ${errorText(e)}`, 'error');
    }
  }

  function handleAlbumClick(albumItem: OnlineDetailGridItem) {
    const c = getCtx();
    if (!c || !c.pluginSource) return;
    const isLx = isLxEngine() && c.lxSourceId;
    const album = albumItem as OnlineDetailAlbumRow;
    pushDetail({
      type: 'album',
      title: album.name,
      subtitle: album.artist || '',
      coverUrl: album.coverUrl || '',
      pluginSource: c.pluginSource,
      rawData: album.rawData as OnlineDetailRawData,
      platformId: (album as { platformId?: string }).platformId || String(album.id),
      ...(isLx ? { engineType: 'lx' as const, lxSourceId: c.lxSourceId } : { engineType: 'musicfree' as const }),
    });
  }

  function handleUserPlaylistClick(playlistId: string) {
    const playlist = viewedPlaylists.value.find(p => p.id === playlistId);
    if (!playlist) return;
    const songs = playlist.songs ?? [];
    pushDetail({
      type: 'playlist',
      title: playlist.name,
      subtitle: `${songs.length} 首歌曲`,
      coverUrl: playlist.cloudCoverUrl || firstRemoteSongCover(songs) || '',
      engineType: 'musicfree',
      rawData: { userPlaylistSongs: songs },
      platformId: playlist.id,
    });
  }

  return {
    handleOnlineViewArtist,
    handleOnlineViewAlbum,
    handleAlbumClick,
    handleUserPlaylistClick,
  };
}
