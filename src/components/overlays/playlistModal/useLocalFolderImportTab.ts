import { computed, onMounted, onUnmounted, ref, type Ref } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import type { Song } from '../../../types';
import { fileApi } from '../../../services/tauri/fileApi';
import { cloudProviderById, cloudProviders } from '../../../services/cloud/cloudRegistry';
import { CloudCredentialsStore } from '../../../services/cloud/cloudCredentialsStore';
import { listAllCloudAudio } from '../../../services/cloud/cloudScopedQuery';
import { cloudFileToSong } from '../../../features/library/cloudFolderTree';
import { toEnglishWhenEnglish } from '../../../features/i18n';
import { errorMessageText } from '../../../utils/errorMessage';
import { useToast } from '../../../composables/toast';

export type CloudFolderPick = {
  providerId: string;
  accountId: string;
  providerName: string;
  folders: Array<{ key: string; name: string }>;
};

interface LocalFolderImportTabOptions {
  importing: Ref<boolean>;
  finishImport: (commit: () => void) => void;
  onImportLocal: (payload: { name: string; songs: Song[] }) => void;
}

/** 歌单弹窗「本地导入」页：本地文件夹与网盘文件夹互斥选择、递归读取与创建。 */
export function useLocalFolderImportTab(options: LocalFolderImportTabOptions) {
  const { showToast } = useToast();

  const localPlaylistName = ref('');
  const localPlaylistNameRef = ref<HTMLInputElement | null>(null);
  const localFolderPath = ref('');
  const localImportError = ref('');

  // 网盘文件夹导入（与移动端同款）：与本地文件夹互斥，后选的生效。
  // 歌曲以 cloud:// 引用入库（不落盘），播放走网盘直链管线
  const cloudBrowserExpanded = ref(false);
  const cloudPicked = ref<CloudFolderPick | null>(null);
  const hasCloudAccount = ref(false);
  let unsubCloudCreds: (() => void) | null = null;

  const refreshCloudBound = async () => {
    let hasBoundAccount = false;
    for (const p of cloudProviders) {
      const accs = await CloudCredentialsStore.instance.accountsFor(p.id);
      if (accs.length > 0) {
        hasBoundAccount = true;
        break;
      }
    }
    hasCloudAccount.value = hasBoundAccount;
  };

  const cloudPickedLabel = computed(() => {
    const picked = cloudPicked.value;
    if (!picked) return '';
    if (picked.folders.length === 1) return picked.folders[0].name;
    return `已选 ${picked.folders.length} 个文件夹`;
  });

  const handleCloudPick = (payload: CloudFolderPick) => {
    if (payload.folders.length === 0) return;
    cloudPicked.value = payload;
    localFolderPath.value = ''; // 与本地文件夹互斥
    cloudBrowserExpanded.value = false; // 选完收起浏览器
    if (!localPlaylistName.value.trim()) {
      localPlaylistName.value = payload.folders[0].name;
    }
  };

  const canConfirm = computed(() => {
    return localPlaylistName.value.trim().length > 0
      && (localFolderPath.value.length > 0 || !!cloudPicked.value)
      && !options.importing.value;
  });

  const confirmText = computed(() => {
    return options.importing.value ? '读取中…' : '读取并创建';
  });

  function reset() {
    localPlaylistName.value = '';
    localFolderPath.value = '';
    localImportError.value = '';
    cloudPicked.value = null;
    cloudBrowserExpanded.value = false;
  }

  const handleChooseLocalFolder = async () => {
    if (options.importing.value) return;

    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: toEnglishWhenEnglish('选择包含音乐的文件夹'),
      });
      if (typeof selected === 'string') {
        localFolderPath.value = selected;
        cloudPicked.value = null; // 与网盘文件夹互斥
        localImportError.value = '';
      }
    } catch (e: unknown) {
      localImportError.value = `选择文件夹失败: ${errorMessageText(e)}`;
    }
  };

  async function handleDroppedPaths(paths: string[]) {
    for (const p of paths) {
      try {
        const isDir = await fileApi.isDirectory(p);
        if (isDir) {
          localFolderPath.value = p;
          cloudPicked.value = null; // 与网盘文件夹互斥
          localImportError.value = '';
          break;
        }
      } catch {
        // 忽略判断失败的路径
      }
    }
    if (!localFolderPath.value) {
      localImportError.value = '请拖入文件夹';
    }
  }

  /** 网盘导入：递归收集所选文件夹（含子目录）音频，歌曲以 cloud:// 引用
   * 入库（不落盘、不进本地库扫描），播放走网盘直链管线（cloudFileToSong
   * 同网盘浏览页链路）。大文件夹遍历可能较慢；个别子目录失败会被跳过。 */
  const importFromCloudFolder = async (name: string, picked: CloudFolderPick) => {
    localImportError.value = '';
    options.importing.value = true;
    try {
      const provider = cloudProviderById(picked.providerId);
      if (!provider) throw new Error('网盘服务不存在');
      const cred =
        (await CloudCredentialsStore.instance.credFor(picked.providerId, picked.accountId)) ??
        (await CloudCredentialsStore.instance.soleCredFor(picked.providerId));
      if (!cred || Object.keys(cred).length === 0) {
        throw new Error('网盘账号未绑定或已失效');
      }
      const files = await listAllCloudAudio(
        provider,
        cred,
        picked.folders.map((f) => f.key),
      );
      if (files.length === 0) {
        localImportError.value = '所选网盘文件夹中没有支持的音乐文件';
        showToast('所选网盘文件夹中没有支持的音乐文件', 'error');
        return;
      }
      const songs = files.map((f) =>
        cloudFileToSong(f, provider.id, picked.providerName, picked.accountId),
      );
      showToast(`成功读取 ${songs.length} 首歌曲`, 'success');
      options.finishImport(() => options.onImportLocal({ name, songs }));
    } catch (e: unknown) {
      localImportError.value = `读取网盘文件夹失败: ${errorMessageText(e)}`;
      showToast(`读取网盘文件夹失败: ${errorMessageText(e)}`, 'error');
    } finally {
      options.importing.value = false;
    }
  };

  async function confirmImport() {
    const name = localPlaylistName.value.trim();
    if (!name || options.importing.value) return;
    // 网盘文件夹导入：cloud:// 引用入库，播放走网盘直链管线
    if (cloudPicked.value) {
      await importFromCloudFolder(name, cloudPicked.value);
      return;
    }
    if (!localFolderPath.value) return;

    localImportError.value = '';
    options.importing.value = true;
    try {
      const songs = await fileApi.parseMusicFolder(localFolderPath.value);
      if (songs.length === 0) {
        localImportError.value = '所选文件夹中未读取到支持的音乐文件';
        showToast('所选文件夹中未读取到支持的音乐文件', 'error');
        return;
      }

      showToast(`成功读取 ${songs.length} 首歌曲`, 'success');
      options.finishImport(() => options.onImportLocal({ name, songs }));
    } catch (e: unknown) {
      localImportError.value = `读取文件夹失败: ${errorMessageText(e)}`;
      showToast(`读取文件夹失败: ${errorMessageText(e)}`, 'error');
    } finally {
      options.importing.value = false;
    }
  }

  // 网盘绑定状态就绪即刷新（登录同步后台导入绑定后无需重开弹窗）
  onMounted(() => {
    void refreshCloudBound();
    unsubCloudCreds = CloudCredentialsStore.instance.subscribe(() => {
      void refreshCloudBound();
    });
  });

  onUnmounted(() => {
    unsubCloudCreds?.();
    unsubCloudCreds = null;
  });

  return {
    localPlaylistName,
    localPlaylistNameRef,
    localFolderPath,
    localImportError,
    cloudBrowserExpanded,
    cloudPicked,
    hasCloudAccount,
    cloudPickedLabel,
    refreshCloudBound,
    handleCloudPick,
    handleChooseLocalFolder,
    handleDroppedPaths,
    canConfirm,
    confirmText,
    reset,
    confirmImport,
  };
}
