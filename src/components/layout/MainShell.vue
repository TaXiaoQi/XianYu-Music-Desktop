<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { storeToRefs } from 'pinia';

import { useAppShell } from '../../composables/useAppShell';
import { useWindowMaterial } from '../../composables/windowMaterial';
import { useDesktopLyricsWindowBridge } from '../../composables/useDesktopLyricsWindowBridge';
import { useUiStore } from '../../stores/ui';
import { useThemeSettings } from '../../composables/useThemeSettings';
import { useAnnouncement } from '../../composables/useAnnouncement';
import { useFeedbackNotification } from '../../composables/useFeedbackNotification';
import { useNicknameChangeNotification } from '../../composables/useNicknameChangeNotification';
import { useListenResetNotification } from '../../composables/useListenResetNotification';
import { useLxUpdateAlert } from '../../composables/useLxUpdateAlert';
import { useUpdateCheck } from '../../composables/useUpdateCheck'; // 更新检查
import { useOnboarding } from '../../composables/useOnboarding';
import { useSettingsStore } from '../../stores/settings/store';
import { useSongInfoDialog } from '../../composables/useSongInfoDialog';
import { useDownloadDialog } from '../../composables/useDownloadDialog';
import { showBetaGateDialog, showBetaUnverifiedDialog } from '../../composables/useBanDialog';
import { verifyBetaAccess } from '../../services/domain/updateService';
import { appApi } from '../../services/tauri/appApi';
import { APP_VERSION } from '../../../version';

import Sidebar from './Sidebar.vue';
import TitleBar from './TitleBar.vue';
import PlayerFooter from './PlayerFooter.vue';
import GlobalBackground from './GlobalBackground.vue';
import StartupCompositionMask from './shell/StartupCompositionMask.vue';
import DragDropHint from './shell/DragDropHint.vue';
import LibraryScanToast from './shell/LibraryScanToast.vue';
import AnnouncementModalStack from './shell/AnnouncementModalStack.vue';
import GlobalDialogLayer from './shell/GlobalDialogLayer.vue';
import {
  LazyOnboardingModal,
  LazyPlayQueueSidebar,
  LazyCommentPanel,
  LazyPlayerDetail,
  LazyAddToPlaylistModal,
  LazySongInfoModal,
  LazyDownloadDialog,
  LazyUpdateModal,
  LazyLxUpdateAlertModal,
} from './shell/lazyShellOverlays';

defineProps<{
  sleep?: boolean;
}>();

const {
  isMiniMode,
  isExternalDragActive,
  libraryScanProgress,
  libraryScanPhaseLabel,
  libraryScanFolderLabel,
  libraryScanPercent,
  isFooterVisible,
  mainContainerClass,
  mainBlurStyle,
  footerContainerClass,
  footerBlurStyle,
  showAddToPlaylistModal,
  playlistAddTargetSongs,
  excludedPlaylistId,
  closeAddToPlaylistDialog,
  handleGlobalAdd,
} = useAppShell();

const {
  isSongInfoVisible: trackInfoShown,
  currentSongInfo: trackInfoData,
  songInfoInitialAction: trackInfoEntry,
  closeSongInfo: dismissTrackInfo,
} = useSongInfoDialog();

const {
  isDownloadDialogVisible: downloadShown,
  currentDownloadSong: downloadTarget,
  currentDownloadInitialQuality: downloadEntry,
  closeDownloadDialog: dismissDownload,
} = useDownloadDialog();

const {
  startupCompositionMaskVisible: bootVeilShown,
  fullscreenAnimState: routeSwapMotion,
} = storeToRefs(useUiStore());
const {
  materialTransitionMaskVisible: materialVeilShown,
  materialSwitching: materialVeilActive,
  activeWindowMaterial,
} = useWindowMaterial();

// —— macOS 原生窗口圆角：无装饰窗口默认直角，用 CSS 圆角 + 透明窗口实现 ——
// 原生全屏（isFullscreen）或应用沉浸式全屏时恢复直角，避免全屏露角。
const IS_MACOS_PLATFORM = typeof navigator !== 'undefined' && navigator.userAgent.includes('Macintosh');
const nativeFullscreen = ref(false);
const { isImmersiveFullscreen: appImmersiveFullscreen } = storeToRefs(useUiStore());
// AMLL 皮肤：详情页展开时隐藏全局底栏（控制区移入详情页左列）
const { showPlayerDetail: playerDetailOpen } = storeToRefs(useUiStore());
const { theme: shellTheme } = useThemeSettings();
const amllDetailHidesFooter = computed(
  () => playerDetailOpen.value === true && shellTheme.value?.playerDetailStyle === 'amll',
);
const shouldRoundWindow = computed(
  () => IS_MACOS_PLATFORM && !nativeFullscreen.value && !appImmersiveFullscreen.value,
);
const materialActive = computed(() => activeWindowMaterial.value !== 'none');

let isUnmountedFlag = false;
let unlistenWindowResize: (() => void) | null = null;
const syncNativeFullscreenState = async () => {
  try {
    nativeFullscreen.value = await getCurrentWindow().isFullscreen();
  } catch {
    // 非 Tauri 环境静默忽略
  }
};

onMounted(() => {
  if (!IS_MACOS_PLATFORM) return;
  void syncNativeFullscreenState();
  getCurrentWindow().onResized(() => {
    void syncNativeFullscreenState();
  }).then((unlisten) => {
    if (isUnmountedFlag) {
      unlisten();
      return;
    }
    unlistenWindowResize = unlisten;
  });
});

onUnmounted(() => {
  isUnmountedFlag = true;
  unlistenWindowResize?.();
  unlistenWindowResize = null;
});

useDesktopLyricsWindowBridge();

const {
  announcementVisible: noticeShown,
  currentAnnouncement: noticeData,
  checkAnnouncement: pollNotice,
  closeAnnouncement: dismissNotice,
  handleAnnouncementAction: applyNoticeAction,
} = useAnnouncement();

const {
  feedbackVisible: feedbackShown,
  currentFeedbackNotification: feedbackData,
  checkFeedbackNotification: pollFeedback,
  closeFeedbackNotification: dismissFeedback,
} = useFeedbackNotification();

const {
  nicknameVisible: nicknameShown,
  currentNicknameNotification: nicknameData,
  checkNicknameChangeNotification: pollNickname,
  closeNicknameChangeNotification: dismissNickname,
} = useNicknameChangeNotification();

const {
  listenResetVisible: listenResetShown,
  currentListenResetNotification: listenResetData,
  checkListenResetNotification: pollListenReset,
  closeListenResetNotification: dismissListenReset,
} = useListenResetNotification();

const {
  lxUpdateAlertVisible: lxUpdateAlertShown,
  currentLxUpdateAlert: lxUpdateAlertData,
  isApplyingLxUpdate,
  startLxUpdateAlertListener,
  stopLxUpdateAlertListener,
  dismissLxUpdateAlert: dismissLxUpdateAlert,
  confirmLxUpdateAlert: applyLxUpdate,
} = useLxUpdateAlert();

const { // 解构更新状态
  updateVisible: upgradeShown,
  latestUpdate: upgradeInfo,
  closeUpdate: dismissUpgrade,
  isDownloading, // 下载中标记
  downloadProgress, // 下载进度
  isStoreEdition, // 商店版：更新走商店跳转
  downloadAndInstall, // 下载安装
  checkUpdateOnStartup: pollUpgradeOnStartup,
} = useUpdateCheck(); // 解构结束
/* --- 首次启动引导与启动期例行检查 --- */
const { showOnboarding, completeOnboarding } = useOnboarding();
const preferenceHub = useSettingsStore();

/* --- 启动时主界面外观样式（毛玻璃强度透传） --- */
const mainSurfaceStyle = computed(() => ({ backdropFilter: mainBlurStyle.value }));
const footerSurfaceStyle = computed(() => ({ backdropFilter: footerBlurStyle.value }));

/* --- 内测资格门槛（最高优先级，开屏即检查；fail-closed：无法验证也锁定）--- */
let betaGateSettled = false;

const runBetaAccessGate = async () => {
  if (import.meta.env.DEV || betaGateSettled) return;
  if (!/-beta/i.test(APP_VERSION)) return;

  while (true) {
    const verdict = await verifyBetaAccess();
    if (verdict) {
      if (verdict.allowed) return;
      betaGateSettled = true;
      const exitConfirmed = await showBetaGateDialog(verdict.pending);
      if (exitConfirmed) await appApi.exitApp();
      return;
    }
    const retry = await showBetaUnverifiedDialog();
    if (!retry) {
      betaGateSettled = true;
      await appApi.exitApp();
      return;
    }
  }
};

const runStartupChecks = () => {
  pollNotice();
  pollFeedback();
  pollNickname();
  pollListenReset();
  if (preferenceHub.settings.checkUpdateOnStartup) {
    pollUpgradeOnStartup();
  }
};

const handleOnboardingComplete = () => {
  completeOnboarding();
  void runBetaAccessGate().then(runStartupChecks);
};

onMounted(() => {
  if (!showOnboarding.value) {
    void runBetaAccessGate().then(runStartupChecks);
  }

  void startLxUpdateAlertListener();

  const notificationTicker = setInterval(() => {
    pollFeedback(noticeShown.value);
    pollNickname(noticeShown.value || feedbackShown.value);
    pollListenReset(noticeShown.value || feedbackShown.value || nicknameShown.value);
  }, 60_000);

  onUnmounted(() => {
    clearInterval(notificationTicker);
    stopLxUpdateAlertListener();
  });
});
</script>

<template>
  <div
    class="relative flex h-screen w-full flex-col overflow-hidden font-sans text-gray-800 dark:text-gray-200"
    :class="[
      { 'material-switching': materialVeilActive },
      shouldRoundWindow ? 'rounded-[10px]' : '',
      shouldRoundWindow && !materialActive ? 'bg-white dark:bg-[#262626]' : '',
    ]"
  >
    <template v-if="!sleep">
      <template v-if="showOnboarding">
        <LazyOnboardingModal
          v-if="!isMiniMode"
          visible
          @update:visible="showOnboarding = $event"
          @complete="handleOnboardingComplete"
        />
      </template>

      <template v-else>
        <transition
          name="window-restore"
        >
          <GlobalBackground v-if="!isMiniMode" />
        </transition>

        <transition
          name="startup-composition-mask"
        >
          <StartupCompositionMask v-if="bootVeilShown && !isMiniMode" />
        </transition>

        <transition
          name="material-transition-mask"
        >
          <div
            v-if="materialVeilShown && !isMiniMode"
            class="material-transition-mask pointer-events-none fixed inset-0 z-[9999] bg-white dark:bg-[#262626]"
            :class="shouldRoundWindow ? 'rounded-[10px]' : ''"
          ></div>
        </transition>

        <transition
          name="drop-overlay"
        >
          <DragDropHint v-if="isExternalDragActive && !isMiniMode" />
        </transition>

        <transition
          name="scan-progress"
        >
          <LibraryScanToast
            v-if="!isMiniMode && libraryScanProgress"
            :snapshot="libraryScanProgress"
            :phase-label="libraryScanPhaseLabel"
            :folder-label="libraryScanFolderLabel"
            :percent="libraryScanPercent"
          />
        </transition>

        <div
          v-if="!isMiniMode"
          class="relative z-10 flex flex-1 overflow-hidden transition-colors duration-500"
          :class="[
            mainContainerClass,
            // 与 PlayerDetail 同理：mac 全屏动画交给系统原生，前端不再叠
            // CSS 合成层动画（透明窗口上动画结束回收层会闪一帧）。
            !IS_MACOS_PLATFORM && routeSwapMotion === 'entering' ? 'fs-entering' : '',
            !IS_MACOS_PLATFORM && routeSwapMotion === 'exiting' ? 'fs-exiting' : '',
          ]"
          :style="mainSurfaceStyle"
        >
          <Sidebar />

          <div class="flex min-w-0 flex-1 flex-col">
            <TitleBar />
            <main class="relative min-h-0 flex-1 overflow-hidden">
              <router-view
                v-slot="{ Component, route }"
              >
                <transition name="page-fade" :css="true" mode="out-in">
                  <component
                    :is="Component"
                    :key="String(route.name ?? route.path)"
                  />
                </transition>
              </router-view>
            </main>
          </div>
        </div>

        <div
          v-if="isFooterVisible && !isMiniMode"
          class="z-[60] relative transition-colors duration-500"
          :class="footerContainerClass"
          :style="footerSurfaceStyle"
        >
          <LazyPlayerDetail />

          <transition name="footer-slide">
            <PlayerFooter v-if="!amllDetailHidesFooter" />
          </transition>
        </div>

        <LazyPlayQueueSidebar v-if="!isMiniMode" />
        <LazyCommentPanel v-if="!isMiniMode" />

        <LazyAddToPlaylistModal
          v-if="showAddToPlaylistModal && !isMiniMode"
          :visible="showAddToPlaylistModal"
          :selectedCount="playlistAddTargetSongs.length"
          :excluded-playlist-id="excludedPlaylistId"
          @close="closeAddToPlaylistDialog"
          @add="handleGlobalAdd"
        />

        <LazySongInfoModal
          v-if="trackInfoShown && !isMiniMode"
          :visible="trackInfoShown"
          :song="trackInfoData"
          :initial-action="trackInfoEntry"
          @close="dismissTrackInfo"
        />

        <LazyDownloadDialog
          v-if="!isMiniMode"
          :visible="downloadShown"
          :song="downloadTarget"
          :initial-quality="downloadEntry"
          @close="dismissDownload"
        />

        <AnnouncementModalStack
          v-if="!isMiniMode"
          :announcement-visible="noticeShown"
          :announcement-payload="noticeData"
          :feedback-visible="feedbackShown"
          :feedback-payload="feedbackData"
          :nickname-visible="nicknameShown"
          :nickname-payload="nicknameData"
          :listen-reset-visible="listenResetShown"
          :listen-reset-payload="listenResetData"
          @close-announcement="dismissNotice"
          @action-announcement="applyNoticeAction"
          @close-feedback="dismissFeedback"
          @close-nickname="dismissNickname"
          @close-listen-reset="dismissListenReset"
        />

        <LazyLxUpdateAlertModal
          v-if="!isMiniMode"
          :visible="lxUpdateAlertShown"
          :alert="lxUpdateAlertData"
          :is-updating="isApplyingLxUpdate"
          @close="dismissLxUpdateAlert"
          @confirm="applyLxUpdate"
        />

        <LazyUpdateModal
          v-if="upgradeShown && !isMiniMode"
          :visible="upgradeShown"
          :update="upgradeInfo"
          :is-downloading="isDownloading"
          :progress="downloadProgress"
          :is-store="isStoreEdition"
          @close="dismissUpgrade"
          @download="downloadAndInstall"
        />
      </template>
    </template>

    <GlobalDialogLayer />
  </div>
</template>

<style>
/* ---- 路由页切换：下方 8px 上移淡入 / 上方 6px 淡出（reduced-motion 下由 style.css 覆盖为纯透明度） ---- */
.page-fade-enter-active, .page-fade-leave-active {
  transition:
    opacity var(--motion-dur-base) var(--motion-ease-emphasized),
    transform var(--motion-dur-base) var(--motion-ease-emphasized);
}
.page-fade-leave-active { pointer-events: none; }
.page-fade-enter-from { opacity: 0; transform: translateY(8px) scale(0.996); }
.page-fade-leave-to { opacity: 0; transform: translateY(-6px) scale(0.996); }

.footer-slide-enter-active, .footer-slide-leave-active { transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1); overflow: hidden; }
.footer-slide-enter-from, .footer-slide-leave-to { transform: translateY(100%); max-height: 0 !important; opacity: 0; }
.footer-slide-enter-to, .footer-slide-leave-from { transform: translateY(0); max-height: 80px !important; opacity: 1; }

.window-restore-enter-active { transition: opacity 0.4s ease-out, transform 0.4s cubic-bezier(0.16, 1, 0.3, 1); }
.window-restore-leave-active { transition: none; }
.window-restore-enter-from { opacity: 0; transform: scale(0.95); }
.window-restore-leave-to { opacity: 0; }

.material-transition-mask-enter-active { transition: none; }
.material-transition-mask-leave-active { transition: opacity 0.2s ease; }
.material-transition-mask-leave-to { opacity: 0; }

.material-switching, .material-switching *:not(.material-transition-mask) { transition: none !important; }
</style>
