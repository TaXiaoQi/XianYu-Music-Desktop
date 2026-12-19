import { listen, type EventCallback } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { onMounted, onUnmounted, ref } from 'vue';

import { appApi } from '../services/tauri/appApi';
import { logApplicationEvent } from '../services/applicationLogger';
import { importPluginScriptsFromPaths } from '../services/domain/pluginImport';
import { usePlaybackStore } from '../features/playback/store';
import { useSettingsStore } from '../features/settings/store';
import { useUiStore } from '../shared/stores/ui';

import { modalDragInterceptActive } from './dragState';

type ExternalPathSource = 'drop' | 'open';

/** 仅识别带 URL scheme 的远程样式地址（如 https://、asset://），其余视为本地文件。 */
const REMOTE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/** 插件脚本/清单的后缀形态（与拖放路径的宽松判断保持一致语义）。 */
const PLUGIN_SUFFIX_PATTERN = /\.(js|json)$/i;

interface ExternalPathBridgeContract {
  handleExternalPaths: (paths: string[], options?: { source?: ExternalPathSource }) => Promise<void>;
  beforeWindowShow?: () => Promise<unknown>;
  afterWindowShow?: () => Promise<unknown> | void;
}

interface RevealWindowHandle {
  show: () => Promise<unknown>;
  setFocus: () => Promise<unknown>;
}

interface RevealWindowHooks {
  beforeShow?: () => Promise<unknown>;
  afterShow?: () => Promise<unknown> | void;
}

const trimValue = (value: string) => (value || '').trim();

const looksRemote = (value: string) => REMOTE_SCHEME_PATTERN.test(trimValue(value));

const namesPluginEntry = (value: string) => PLUGIN_SUFFIX_PATTERN.test(trimValue(value));

/** 拖放场景不 trim，直接按小写后缀判断是否为纯插件拖入。 */
const dropNamesPluginEntry = (value: string) => {
  const lowered = value.toLowerCase();
  return lowered.endsWith('.js') || lowered.endsWith('.json');
};

function splitLocalEntries(paths: string[]) {
  const pluginScripts = paths.filter(p => namesPluginEntry(p));
  const audioPaths = paths.filter(p => !namesPluginEntry(p));
  return { pluginScripts, audioPaths };
}

/**
 * 启动揭示的标准动作序列：先跑 beforeShow（铺底），
 * 再显示并聚焦窗口，最后执行 afterShow（收遮罩）。
 */
export async function showMainWindowAfterStartup(
  appWindow: RevealWindowHandle,
  hooks: RevealWindowHooks = {},
) {
  await hooks.beforeShow?.();
  await appWindow.show();
  await appWindow.setFocus();
  await hooks.afterShow?.();
}

/**
 * 单实例/文件关联运行期转发后的主窗揭示：
 * Rust 侧不再抢先亮窗（否则「打开本地音频默认 mini 小窗」会先闪一下主窗），
 * 由前端在未进入 mini 小窗时补上显示与聚焦；窗口已可见时 show/focus 无副作用。
 */
async function revealMainWindowAfterExternalPaths() {
  try {
    const appWindow = getCurrentWindow();
    await appWindow.unminimize();
    await appWindow.show();
    await appWindow.setFocus();
  } catch (error) {
    console.error('Failed to reveal main window after external paths:', error);
  }
}

export function useExternalPathBridge(bridgeOptions: ExternalPathBridgeContract) {
  const { handleExternalPaths, beforeWindowShow, afterWindowShow } = bridgeOptions;

  const playbackStore = usePlaybackStore();
  const settingsStore = useSettingsStore();
  const uiStore = useUiStore();

  const dragActive = ref(false);

  let pathTaskChain: Promise<void> = Promise.resolve();
  const detachFns: Array<() => void> = [];
  let listenersDisposed = false;

  /** 外部路径处理必须串行，后到的批次排在前一批完成之后。 */
  const queueExternalPaths = (paths: string[], source: ExternalPathSource) => {
    pathTaskChain = pathTaskChain
      .then(() => handleExternalPaths(paths, { source }))
      .catch((error) => {
        console.error('Failed to process external paths:', error);
      });
    return pathTaskChain;
  };

  /** 消费后端攒下的待打开路径：本地插件脚本走导入，音频走统一入队。 */
  const drainPendingOpenPaths = async (run: { startup?: boolean } = {}) => {
    try {
      const incoming = await appApi.consumePendingOpenPaths();
      const localPaths = incoming.filter(p => !looksRemote(p));
      if (localPaths.length > 0) {
        const { pluginScripts, audioPaths } = splitLocalEntries(localPaths);
        if (pluginScripts.length > 0) {
          await importPluginScriptsFromPaths(pluginScripts);
        }
        if (audioPaths.length > 0) {
          if (run.startup) {
            playbackStore.markExternalStartupFile();
          }
          logApplicationEvent(
            'info',
            '外部路径',
            'mini',
            `处理外部文件 来源=open 数量=${audioPaths.length} 设置=${settingsStore.settings.openLocalAudioInMiniWindow ? 1 : 0} 启动=${run.startup ? 1 : 0}`,
          );
          await queueExternalPaths(audioPaths, 'open');
          logApplicationEvent(
            'info',
            '外部路径',
            'mini',
            `入队完成 isMiniMode=${uiStore.isMiniMode ? 1 : 0}`,
          );
        }
      }
    } catch (error) {
      console.error('Failed to consume pending open paths:', error);
    } finally {
      if (run.startup) {
        playbackStore.markStartupPathsResolved();
      }
    }
  };

  const bindDragAndOpenListeners = async () => {
    // 组件可能在 listen() resolve 前就被卸载：注册完直接反注册，避免监听器泄漏。
    const register = async <T,>(
      event: string,
      handler: EventCallback<T>,
    ) => {
      const detach = await listen<T>(event, handler);
      if (listenersDisposed) detach();
      else detachFns.push(detach);
    };

    await register<{ paths: string[] }>(
      'tauri://drag-drop',
      async (event) => {
        dragActive.value = false;
        if (modalDragInterceptActive.value) return;
        const paths = event.payload?.paths ?? [];
        if (paths.length > 0 && paths.every(dropNamesPluginEntry)) {
          return;
        }
        await queueExternalPaths(paths, 'drop');
      },
    );
    await register('tauri://drag-over', () => {
      if (modalDragInterceptActive.value) return;
      dragActive.value = true;
    });

    await register('tauri://drag-leave', () => {
      dragActive.value = false;
    });

    await register('app:open-paths', async () => {
      await drainPendingOpenPaths();
      if (uiStore.isMiniMode) {
        return;
      }
      await revealMainWindowAfterExternalPaths();
    });
  };

  /** 开机自启且勾选「启动时最小化到托盘」时不亮主窗，转交 App.vue 的托盘睡眠簿记。 */
  const maybeEnterTraySleepOnStartup = async () => {
    const launchedAtStartup = await appApi.wasLaunchedAtStartup().catch(() => false);
    if (launchedAtStartup && settingsStore.settings.launchOnStartupMinimized) {
      uiStore.mainWindowUiSleepRequested = true;
      await getCurrentWindow().hide();
      return true;
    }
    return false;
  };

  onMounted(async () => {
    await bindDragAndOpenListeners();

    await drainPendingOpenPaths({ startup: true });

    // mini 小窗接管（打开本地音频文件 → 小窗形态）：主窗保持隐藏，跳过启动揭示
    if (uiStore.isMiniMode) {
      return;
    }

    if (await maybeEnterTraySleepOnStartup()) {
      return;
    }

    try {
      await showMainWindowAfterStartup(getCurrentWindow(), {
        beforeShow: beforeWindowShow,
        afterShow: afterWindowShow,
      });
    } catch (error) {
      console.error('Failed to show window on startup:', error);
    }
  });

  onUnmounted(() => {
    listenersDisposed = true;
    detachFns.forEach(detach => detach());
  });

  return {
    isExternalDragActive: dragActive,
  };
}
