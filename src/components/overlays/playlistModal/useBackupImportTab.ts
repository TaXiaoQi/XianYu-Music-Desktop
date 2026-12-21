import { computed, ref, type Ref } from 'vue';
import { open } from '@tauri-apps/plugin-dialog';
import { SUPPORTED_IMPORT_EXTENSIONS, importBackupFile } from '../../../services/domain/backupImport';
import type { ImportedPlaylist } from '../../../services/domain/backupImport';
import {
  describeBackupVersion,
  preparePluginBackupFileContent,
  type PreparedPluginBackupImport,
} from '../../../services/domain/pluginBackupImport';
import { getStoredPlugins } from '../../../services/domain/pluginEngine';
import { toEnglishWhenEnglish } from '../../../features/i18n';
import { errorMessageText } from '../../../utils/errorMessage';
import { useToast } from '../../../composables/toast';

interface BackupImportTabOptions {
  importing: Ref<boolean>;
  finishImport: (commit: () => void) => void;
  onImportBackupOnline: (payload: PreparedPluginBackupImport) => void;
  onImportBackup: (payload: ImportedPlaylist[]) => void;
}

/** 歌单弹窗「备份导入」页：文件选择、解析预览与确认提交。 */
export function useBackupImportTab(options: BackupImportTabOptions) {
  const { showToast } = useToast();

  const backupFilePath = ref('');
  const backupFileName = ref('');
  const backupDetectedFormat = ref('');
  const backupPreviewPlaylists = ref<ImportedPlaylist[]>([]);
  const backupImportError = ref('');
  const backupPluginResult = ref<PreparedPluginBackupImport | null>(null);

  const backupIsJson = computed(() => {
    if (!backupFilePath.value) return false;
    const ext = backupFilePath.value.toLowerCase().match(/\.([^.]+)$/)?.[1] || '';
    return ext === 'json' || ext === 'zip' || ext === 'lxmc';
  });

  const canConfirm = computed(() => {
    if (options.importing.value) return false;
    if (backupIsJson.value) {
      return !!backupPluginResult.value && backupPluginResult.value.importedSongCount > 0;
    }
    return backupPreviewPlaylists.value.length > 0;
  });

  const confirmText = computed(() => {
    return options.importing.value ? '解析中…' : '导入歌单';
  });

  function reset() {
    backupFilePath.value = '';
    backupFileName.value = '';
    backupDetectedFormat.value = '';
    backupPreviewPlaylists.value = [];
    backupImportError.value = '';
    backupPluginResult.value = null;
  }

  const handleChooseBackupFile = async () => {
    if (options.importing.value) return;

    try {
      const selected = await open({
        multiple: false,
        title: toEnglishWhenEnglish('选择备份/播放列表文件'),
        filters: [
          { name: toEnglishWhenEnglish('所有支持的格式'), extensions: SUPPORTED_IMPORT_EXTENSIONS },
          { name: toEnglishWhenEnglish('JSON 备份'), extensions: ['json'] },
          { name: toEnglishWhenEnglish('ZIP 压缩包'), extensions: ['zip'] },
          { name: toEnglishWhenEnglish('M3U 播放列表'), extensions: ['m3u', 'm3u8'] },
          { name: toEnglishWhenEnglish('椒盐音乐导出'), extensions: ['txt'] },
        ],
      });
      if (typeof selected === 'string') {
        await loadBackupFile(selected);
      }
    } catch (e: unknown) {
      backupImportError.value = `选择文件失败: ${errorMessageText(e)}`;
    }
  };

  async function loadBackupFile(filePath: string) {
    backupFilePath.value = filePath;
    backupFileName.value = filePath.split(/[\\/]/).pop() || filePath;
    backupImportError.value = '';
    backupPreviewPlaylists.value = [];
    backupDetectedFormat.value = '';
    backupPluginResult.value = null;
    options.importing.value = true;

    try {
      const ext = filePath.toLowerCase().match(/\.([^.]+)$/)?.[1] || '';

      if (ext === 'json' || ext === 'zip' || ext === 'lxmc') {
        const prepared = await preparePluginBackupFileContent(filePath, getStoredPlugins());
        backupPluginResult.value = prepared;
        const missingInfo = prepared.missingPlugins.length > 0
          ? ` · 缺失 ${prepared.missingPlugins.length} 个插件`
          : '';
        backupDetectedFormat.value = `${describeBackupVersion(prepared)} · ${prepared.importedSongCount}/${prepared.totalSongCount} 首可导入${missingInfo}`;
        showToast(describeBackupVersion(prepared), 'info');
      } else {
        const playlists = await importBackupFile(filePath);
        backupPreviewPlaylists.value = playlists;
        const totalSongs = playlists.reduce((sum, p) => sum + p.songs.length, 0);
        backupDetectedFormat.value = `${playlists.length} 个歌单 · ${totalSongs} 首歌曲`;
      }
    } catch (e: unknown) {
      backupImportError.value = `解析失败: ${errorMessageText(e)}`;
      backupFilePath.value = '';
      backupFileName.value = '';
      backupPluginResult.value = null;
    } finally {
      options.importing.value = false;
    }
  }

  function confirmImport() {
    if (options.importing.value) return;

    if (backupIsJson.value) {
      if (!backupPluginResult.value || backupPluginResult.value.importedSongCount === 0) {
        showToast('没有歌曲可以导入，请查看缺失插件说明', 'info');
        return;
      }
      const result = backupPluginResult.value;
      showToast(`已导入 ${result.importedSongCount} 首歌曲，${result.failures.length} 首未导入`, 'success');
      options.finishImport(() => options.onImportBackupOnline(result));
    } else {
      if (backupPreviewPlaylists.value.length === 0) return;
      const totalSongs = backupPreviewPlaylists.value.reduce(
        (sum, p) => sum + p.songs.length, 0,
      );
      showToast(
        `成功导入 ${backupPreviewPlaylists.value.length} 个歌单，共 ${totalSongs} 首歌曲`,
        'success',
      );
      options.finishImport(() => options.onImportBackup(backupPreviewPlaylists.value));
    }
  }

  return {
    backupFilePath,
    backupFileName,
    backupDetectedFormat,
    backupPreviewPlaylists,
    backupImportError,
    backupPluginResult,
    backupIsJson,
    canConfirm,
    confirmText,
    reset,
    handleChooseBackupFile,
    loadBackupFile,
    confirmImport,
  };
}
