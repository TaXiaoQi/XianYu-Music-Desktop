import { computed, ref } from 'vue';
import { useI18n } from '../../../features/i18n';
import { useToast } from '../../../composables/toast';
import { usePlaybackController } from '../../../features/playback/usePlaybackController';
import { cloudProviderById } from '../../../services/cloud/cloudRegistry';
import { CloudCredentialsStore } from '../../../services/cloud/cloudCredentialsStore';
import type { CloudFile, CloudShareParse } from '../../../services/cloud/cloudTypes';
import type { CloudProvider } from '../../../services/cloud/cloudProvider';
import { parseShareLink } from '../../../services/cloud/shareLinkParser';
import {
  CloudPlayContext,
  cloudSongFromContext,
} from '../../../features/playback/cloudPlaybackResolver';
import { errorText } from '../../../services/tauri/invoke';

/** 目录/音频/其他 三档排序（与移动端浏览页一致）。 */
function sortedFiles(files: CloudFile[]): CloudFile[] {
  const rank = (f: CloudFile) => (f.isDir ? 0 : f.isAudio ? 1 : 2);
  return [...files].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh-CN'));
}

/** 网盘设置 · 分享链接导入：解析预览、直链点播与转存后播放。 */
export function useCloudShareImport() {
  const { t } = useI18n();
  const { showToast } = useToast();
  const { playSong, addSongsToQueue } = usePlaybackController();

  const importLink = ref('');
  const importPwd = ref('');
  const importBusy = ref(false);
  const importProvider = ref<CloudProvider | null>(null);
  const importShare = ref<CloudShareParse | null>(null);
  const importTransferBusy = ref(false);

  const shareAudioFiles = computed(() => sortedFiles((importShare.value?.files ?? []).filter((f) => !f.isDir)));

  const resetImport = () => {
    importProvider.value = null;
    importShare.value = null;
  };

  const parseImport = async () => {
    const raw = importLink.value.trim();
    if (raw === '' || importBusy.value) return;
    const info = await parseShareLink(raw);
    const provider = info ? cloudProviderById(info.providerId) : null;
    if (!info || !provider) {
      showToast(t('cloud.invalidLink'), 'error');
      return;
    }
    importBusy.value = true;
    try {
      const share = await provider.parseShareLink(info.url, importPwd.value.trim() || info.passcode || null);
      importProvider.value = provider;
      importShare.value = share;
    } catch (e) {
      resetImport();
      showToast(errorText(e), 'error');
    } finally {
      importBusy.value = false;
    }
  };

  /** 直链免转存点播；否则转存后按名定位播放（与移动端/手表端一致）。 */
  const playShareFile = (file: CloudFile) => {
    const provider = importProvider.value;
    const share = importShare.value;
    if (!provider || !share) return;
    if (share.directPlayable) {
      void (async () => {
        const accounts = await CloudCredentialsStore.instance.accountsFor(provider.id);
        const accountId = accounts[0]?.accountId ?? '_';
        const ctx = new CloudPlayContext({ provider: provider.id, accountId, file, share });
        void playSong(cloudSongFromContext(ctx, provider.displayName));
      })();
      return;
    }
    void transferAndPlay(file);
  };

  const transferAndPlay = async (clicked: CloudFile) => {
    const provider = importProvider.value;
    const share = importShare.value;
    if (!provider || !share || importTransferBusy.value) return;
    const accounts = await CloudCredentialsStore.instance.accountsFor(provider.id);
    const account = accounts[0];
    if (!account) {
      showToast(t('cloud.needBindFirst'), 'error');
      return;
    }
    importTransferBusy.value = true;
    try {
      const transferred = await provider.transferShareFiles(account.cred, share);
      const audio = transferred.filter((f) => f.isAudio);
      if (audio.length === 0) {
        showToast(t('cloud.noAudio'), 'error');
        return;
      }
      showToast(t('cloud.transferSuccess'), 'success');
      const ordered = sortedFiles(audio);
      const start = Math.max(0, ordered.findIndex((f) => f.name === clicked.name));
      const songs = ordered.map((f) =>
        cloudSongFromContext(
          new CloudPlayContext({ provider: provider.id, accountId: account.accountId, file: f }),
          provider.displayName,
        ),
      );
      const startSong = songs[start];
      if (!startSong) return;
      void playSong(startSong);
      const rest = songs.filter((_, i) => i !== start);
      if (rest.length > 0) addSongsToQueue(rest);
    } catch (e) {
      showToast(errorText(e), 'error');
    } finally {
      importTransferBusy.value = false;
    }
  };

  return {
    importLink,
    importPwd,
    importBusy,
    importProvider,
    importShare,
    importTransferBusy,
    shareAudioFiles,
    resetImport,
    parseImport,
    playShareFile,
    transferAndPlay,
  };
}
