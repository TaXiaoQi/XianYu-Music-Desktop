import { computed, ref, watch, type Ref } from 'vue';
import {
  getImportSourcesFromPlugins,
  importPlaylist,
  importPlaylistFromMusicFreePlugin,
  importPlaylistFromFavorites,
} from '../../../services/domain/playlistImport';
import type { PlaylistImportResult, PlaylistSource } from '../../../services/domain/playlistImport';
import { pluginsVersion } from '../../../services/domain/pluginEngine';
import { errorMessageText } from '../../../utils/errorMessage';

interface NetworkImportTabOptions {
  importing: Ref<boolean>;
  finishImport: (commit: () => void) => void;
  onImport: (payload: { result: PlaylistImportResult; rename?: string }) => void;
}

/** 歌单弹窗「云端导入」页：音源选择、链接搜索预览与确认导入两步流。 */
export function useNetworkImportTab(options: NetworkImportTabOptions) {
  const importInput = ref('');
  const importInputRef = ref<HTMLInputElement | null>(null);
  const importSources = ref<PlaylistSource[]>(getImportSourcesFromPlugins());
  const selectedSource = ref<string>('auto');
  const sourceDropdownOpen = ref(false);
  const importRename = ref('');
  const importRenameRef = ref<HTMLInputElement | null>(null);
  const importError = ref('');
  // 云端导入两步式：先搜索解析出预览（不落库），用户确认后才真正导入
  const importPreview = ref<PlaylistImportResult | null>(null);

  const currentSourceType = computed(() => {
    const src = importSources.value.find(s => s.key === selectedSource.value);
    return src?.type ?? 'lx';
  });

  const selectedSourceName = computed(() => {
    const src = importSources.value.find(s => s.key === selectedSource.value);
    return src?.name ?? '自动识别';
  });

  const canConfirm = computed(() => {
    if (options.importing.value) return false;
    return importPreview.value ? true : importInput.value.trim().length > 0;
  });

  const confirmText = computed(() => {
    if (options.importing.value) return '搜索中…';
    return importPreview.value ? '确认导入' : '搜索';
  });

  watch(pluginsVersion, () => {
    const prevSelected = selectedSource.value;
    importSources.value = getImportSourcesFromPlugins();
    const stillExists = importSources.value.some(s => s.key === prevSelected);
    if (!stillExists && importSources.value.length > 0) {
      selectedSource.value = importSources.value[0].key;
    }
  });

  function reset() {
    importInput.value = '';
    importRename.value = '';
    importError.value = '';
    importPreview.value = null;
    selectedSource.value = 'auto';
    sourceDropdownOpen.value = false;
  }

  const handleSelectSource = (key: string) => {
    selectedSource.value = key;
    sourceDropdownOpen.value = false;
    importError.value = '';
    importPreview.value = null;
  };

  const toggleSourceDropdown = () => {
    sourceDropdownOpen.value = !sourceDropdownOpen.value;
  };

  const closeSourceDropdown = () => {
    sourceDropdownOpen.value = false;
  };

  async function confirmImport() {
    if (options.importing.value) return;
    importError.value = '';
    // 第一步：搜索解析 → 预览（不落库，等用户确认）
    if (!importPreview.value) {
      if (!importInput.value.trim()) return;
      options.importing.value = true;

      try {
        const currentSource = importSources.value.find(s => s.key === selectedSource.value);
        let result: PlaylistImportResult;

        if (currentSource?.type === 'favorites' && currentSource.pluginSource) {
          result = await importPlaylistFromFavorites(
            currentSource.pluginSource,
            importInput.value.trim(),
          );
        } else if (currentSource?.type === 'musicfree' && currentSource.pluginSource) {
          result = await importPlaylistFromMusicFreePlugin(
            currentSource.pluginSource,
            importInput.value.trim(),
          );
        } else {
          result = await importPlaylist(selectedSource.value, importInput.value.trim());
        }

        if (result.songs.length === 0) {
          importError.value = '未找到歌单或歌单为空，请检查链接是否正确';
        } else {
          importPreview.value = result;
        }
      } catch (e: unknown) {
        importError.value = `解析失败: ${errorMessageText(e)}`;
      } finally {
        options.importing.value = false;
      }
      return;
    }

    // 第二步：确认导入
    const rename = importRename.value.trim();
    options.finishImport(() => options.onImport({
      result: importPreview.value!,
      rename: rename.length > 0 ? rename : undefined,
    }));
  }

  return {
    importInput,
    importInputRef,
    importSources,
    selectedSource,
    sourceDropdownOpen,
    importRename,
    importRenameRef,
    importError,
    importPreview,
    currentSourceType,
    selectedSourceName,
    canConfirm,
    confirmText,
    reset,
    handleSelectSource,
    toggleSourceDropdown,
    closeSourceDropdown,
    confirmImport,
  };
}
