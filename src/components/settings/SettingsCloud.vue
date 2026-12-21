<script setup lang="ts">
/**
 * 网盘设置页：绑定管理 / 网盘浏览 / 分享链接导入 三个子视图。
 * 引擎在 services/cloud（与移动端/手表端同构）；本页只做交互编排与展示。
 * WebView 范式的盘在桌面端走内嵌 WebView 登录窗（阿里/迅雷 token 型注入
 * pollScript 轮询、夸克/UC cookie 型原生 Cookie 轮询，命中自动完成绑定），
 * 凭据粘贴框保留兜底；微云捕获规则不可靠仍引导去手机端绑定；139 桌面端
 * 走自绘短信/服务密码表单（Cookie 粘贴兜底）；百度走内嵌 OAuth 授权窗
 * （回调 code 自动回传）。
 */
import { computed, defineAsyncComponent, ref } from 'vue';
import DialogSurface from '../common/modal/DialogSurface.vue';

const ModernModal = defineAsyncComponent(() => import('../common/ModernModal.vue'));

import { useI18n } from '../../features/i18n';
import { cloudProviders } from '../../services/cloud/cloudRegistry';
import { CloudLoginKind } from '../../services/cloud/cloudTypes';
import { useCloudBindManagement } from './cloud/useCloudBindManagement';
import { useCloudShareImport } from './cloud/useCloudShareImport';

const { t } = useI18n();

const {
  accountsMap,
  selectedProviderId,
  selectedProvider,
  bindFormMode,
  loginValues,
  loginExpanded,
  loginBusy,
  smsCooldown,
  smsPromptFor,
  smsPromptCode,
  smsResendCooldown,
  smsResendBusy,
  smsPromptHint,
  closeSmsPrompt,
  supportsBothBindModes,
  fieldCollapsed,
  collapseField,
  boundAccountsFlat,
  boundCountOf,
  sendSms,
  submitLogin,
  resendDeviceSmsCode,
  confirmSmsCode,
  bindDialogLeaving,
  openBind,
  closeBindDialog,
  cookieInput,
  tokenInput,
  oauthBusy,
  openAuthorizePage,
  webviewLoginBusy,
  supportsWebviewLogin,
  openWebviewLoginWindow,
  unbindConfirmShown,
  requestUnbind,
  unbindConfirmText,
  confirmUnbind,
  bindSubmitDisabled,
  bindSubmit,
} = useCloudBindManagement();

const {
  importLink,
  importPwd,
  importBusy,
  importProvider,
  importShare,
  importTransferBusy,
  shareAudioFiles,
  parseImport,
  playShareFile,
} = useCloudShareImport();

// 行间分隔线与 PluginCard 同色（rgba(148,163,184,0.12)）；展开列表行用
// 内联 borderBottom 确保颜色生效（Tailwind 任意值语法在部分环境未生成），
// 列表最后一行由 rowStyle 去线收尾
const rowClass = 'flex flex-wrap items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-white/40 dark:hover:bg-white/10';

// 展开列表行分隔线：只在网盘组之间分割——每组最后一行（组尾账号行；
// 未绑定盘则是盘头行自身）与下一盘头之间有线，组内行无线，列表末行无线。
const rowStyle = (pIdx: number, aIdx: number | null): Record<string, string> => {
  const p = cloudProviders[pIdx];
  if (!p) return {};
  const isGroupTail =
    aIdx === null
      ? (accountsMap.value[p.id] ?? []).length === 0
      : aIdx === (accountsMap.value[p.id] ?? []).length - 1;
  const isListLast = pIdx === cloudProviders.length - 1;
  return isGroupTail && !isListLast ? { borderBottom: '1px solid rgba(148,163,184,0.12)' } : {};
};

// 三段折叠面板：与歌词同步补偿同款「点击展开/收起」交互
const bindPanelOpen = ref(false);
const importPanelOpen = ref(false);
const totalBoundCount = computed(() => boundAccountsFlat.value.length);
const chipClass = 'rounded-lg border px-3 py-1.5 text-xs font-medium transition-all';
const chipActiveClass = 'border-[#EC4141] bg-[#EC4141]/8 text-[#EC4141]';
const chipIdleClass = 'border-gray-200/40 bg-white/20 text-gray-700 hover:border-[#EC4141]/40 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200';
const inputClass = 'rounded-lg border border-gray-200/40 bg-white/30 px-2.5 py-1.5 text-xs text-gray-700 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:placeholder:text-white/30';
const primaryBtnClass = 'rounded-lg bg-[#EC4141] px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';

// 「新建歌单」弹窗（PlaylistModal）同款控件样式：添加账号/短信校验弹窗专用。
const modalLabelClass = 'block text-xs font-medium text-gray-600 dark:text-gray-300';
const modalHintClass = 'text-xs leading-relaxed text-gray-400 dark:text-white/40';
const modalInputClass = 'w-full rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 px-4 py-2.5 text-sm text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-[#EC4141] focus:border-transparent transition-all';
const modalPrimaryBtnClass = 'w-full inline-flex justify-center items-center gap-2 rounded-xl border border-transparent shadow-sm px-4 py-2 text-base font-medium text-white sm:text-sm transition-all duration-200 bg-[#EC4141] hover:bg-red-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#EC4141] disabled:opacity-50 disabled:cursor-not-allowed';
const modalCancelBtnClass = 'w-full inline-flex justify-center rounded-xl border border-gray-300 shadow-sm px-4 py-2 bg-white text-base font-medium text-gray-700 hover:bg-gray-50 sm:text-sm transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-600 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed';

function selectChipClass(active: boolean) {
  return `${chipClass} ${active ? chipActiveClass : chipIdleClass}`;
}
</script>

<template>
  <section class="space-y-3">
    <!-- 标题由宿主（SettingsAccount 网盘分区）提供，这里只渲染内容 -->

    <!-- 平铺分组容器：与其他设置分区同款底色，绑定/浏览/导入三段依次排列 -->
    <div class="flex flex-col overflow-hidden rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
      <!-- 网盘账号绑定 -->
      <button
        type="button"
        class="desktop-setting-row w-full"
        :aria-expanded="bindPanelOpen"
        @click="bindPanelOpen = !bindPanelOpen"
      >
        <div class="min-w-0">
          <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ t('cloud.bindManage') }}</div>
        </div>
        <div class="flex shrink-0 items-center gap-3">
          <div class="text-xs font-medium tabular-nums text-gray-600 dark:text-gray-300">
            {{ totalBoundCount > 0 ? t('cloud.boundCount', { count: totalBoundCount }) : t('cloud.notBound') }}
          </div>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-4 w-4 text-gray-400 transition-transform duration-200"
            :class="bindPanelOpen ? 'rotate-180' : ''"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
          </svg>
        </div>
      </button>
      <transition name="settings-pop-panel">
        <div v-if="bindPanelOpen" class="settings-expand-panel">
          <div
            v-for="(p, pIdx) in cloudProviders"
            :key="p.id"
          >
            <!-- 盘头行：盘名/状态 | 添加账号（红色文字，对齐移动端） -->
            <div :class="rowClass" :style="rowStyle(pIdx, null)">
              <span class="min-w-0 flex-1">
                <span class="block whitespace-nowrap text-sm font-medium text-gray-800 dark:text-gray-200">{{ p.displayName }}</span>
                <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">
                  {{ boundCountOf(p.id) > 0 ? t('cloud.boundCount', { count: boundCountOf(p.id) }) : t('cloud.notBound') }}
                </span>
              </span>
              <button
                v-if="selectedProviderId !== p.id"
                type="button"
                class="shrink-0 text-xs font-medium text-[#EC4141] transition-opacity hover:opacity-75 dark:text-[#ff8b8b]"
                @click="openBind(p)"
              >
                {{ t('cloud.addAccount') }}
              </button>
            </div>

            <!-- 已绑定账号行 -->
            <div
              v-for="(a, aIdx) in accountsMap[p.id] ?? []"
              :key="a.accountId"
              :class="rowClass"
              :style="rowStyle(pIdx, aIdx)"
            >
              <span class="min-w-0 flex-1 truncate text-xs text-gray-600 dark:text-gray-300">
                {{ a.nickname || a.accountId }}
              </span>
              <button
                type="button"
                class="shrink-0 rounded-md border border-gray-200/60 px-2 py-0.5 text-[11px] transition hover:border-red-400/60 hover:text-red-500 dark:border-white/10"
                @click="requestUnbind(p, a)"
              >
                {{ t('cloud.unbindAction') }}
              </button>
            </div>
          </div>

      <!-- 登录面板已改为弹窗（见模板尾部 DialogSurface） -->
        </div>
      </transition>

      <!-- 分享链接导入 -->
      <button
        type="button"
        class="desktop-setting-row w-full"
        :aria-expanded="importPanelOpen"
        @click="importPanelOpen = !importPanelOpen"
      >
        <div class="min-w-0">
          <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ t('cloud.importLink') }}</div>
        </div>
        <div class="flex shrink-0 items-center gap-3">
          <div v-if="importShare" class="max-w-[12rem] truncate text-xs font-medium tabular-nums text-gray-600 dark:text-gray-300">
            {{ t('cloud.recognizedAs', { name: importProvider?.displayName ?? '' }) }}
          </div>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="h-4 w-4 text-gray-400 transition-transform duration-200"
            :class="importPanelOpen ? 'rotate-180' : ''"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
          </svg>
        </div>
      </button>
      <transition name="settings-pop-panel">
        <div v-if="importPanelOpen" class="settings-expand-panel">
          <div class="flex flex-col items-stretch">
            <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="importLink"
            type="text"
            :placeholder="t('cloud.linkPlaceholder')"
            :aria-label="t('cloud.linkPlaceholder')"
            :class="inputClass"
            class="min-w-[16rem] flex-1"
            @keydown.enter="parseImport"
          >
          <input
            v-model="importPwd"
            type="text"
            :placeholder="t('cloud.passcodePlaceholder')"
            :aria-label="t('cloud.passcodePlaceholder')"
            :class="inputClass"
            class="w-36"
          >
          <button type="button" :class="primaryBtnClass" class="shrink-0" :disabled="importBusy" @click="parseImport">
            {{ t('cloud.parseAction') }}
          </button>
        </div>

        <template v-if="importProvider && importShare">
          <div class="mt-3 text-xs text-gray-500 dark:text-gray-400">
            {{ t('cloud.recognizedAs', { name: importProvider.displayName }) }}
          </div>
          <div
            v-for="f in shareAudioFiles"
            :key="f.id"
            class="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200/40 px-3 py-2 dark:border-gray-800/40"
          >
            <span class="min-w-0 flex-1 truncate text-sm text-gray-800 dark:text-gray-200">
              🎵 {{ f.name }}
            </span>
            <button
              type="button"
              :class="selectChipClass(false)"
              class="shrink-0"
              :disabled="importTransferBusy"
              @click="playShareFile(f)"
            >
              {{ importShare.directPlayable ? t('cloud.play') : t('cloud.transferPlay') }}
            </button>
          </div>
          <div v-if="shareAudioFiles.length === 0" class="mt-2 text-xs text-gray-500 dark:text-gray-400">
            {{ t('cloud.noAudio') }}
          </div>
        </template>
          </div>
        </div>
      </transition>
    </div>

    <!-- 短信验证码弹窗（登录风控二次校验，如天翼 -133）：与「新建歌单」弹窗同款外观 -->
    <DialogSurface
      :shown="smsPromptFor !== ''"
      :leaving="false"
      @backdrop-click="closeSmsPrompt"
    >
      <div class="flex flex-col items-stretch">
        <div class="flex flex-col gap-2 px-6 pb-4 pt-5">
          <p class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ t('cloud.smsPromptTitle') }}</p>
          <p :class="modalHintClass">{{ smsPromptHint !== '' ? smsPromptHint : t('cloud.smsPromptBody', { u: smsPromptFor }) }}</p>
          <input
            v-model="smsPromptCode"
            type="text"
            inputmode="numeric"
            maxlength="6"
            :placeholder="t('cloud.smsCode')"
            :class="modalInputClass"
            @keyup.enter="confirmSmsCode"
          />
        </div>
        <div class="flex flex-col gap-3 px-4 py-3 sm:flex-row-reverse bg-gray-50/50 dark:bg-white/5">
          <button
            type="button"
            :class="modalPrimaryBtnClass"
            :disabled="loginBusy || smsPromptCode.trim() === ''"
            @click="confirmSmsCode"
          >
            {{ t('cloud.confirm') }}
          </button>
          <button type="button" :class="modalCancelBtnClass" :disabled="loginBusy" @click="closeSmsPrompt">
            {{ t('cloud.cancel') }}
          </button>
          <button
            type="button"
            :class="modalCancelBtnClass"
            :disabled="smsResendBusy || smsResendCooldown > 0"
            @click="resendDeviceSmsCode"
          >
            {{
              smsResendCooldown > 0
                ? t('cloud.smsResendIn', { s: smsResendCooldown })
                : t('cloud.sendSms')
            }}
          </button>
        </div>
      </div>
    </DialogSurface>

    <!-- 添加账号弹窗：扫码/账密/WebView 引导，与「新建歌单」弹窗同款外观 -->
    <DialogSurface
      :shown="!!selectedProvider"
      :leaving="bindDialogLeaving"
      @backdrop-click="closeBindDialog"
    >
      <div v-if="selectedProvider" class="flex flex-col items-stretch">
        <div class="flex flex-col gap-3 px-6 pb-4 pt-5">
          <p :class="modalLabelClass">{{ t('cloud.bindAction') }} · {{ selectedProvider.displayName }}</p>

          <!-- webviewToken 范式：窗口登录直连（阿里/迅雷），粘贴兜底 -->
          <div
            v-if="selectedProvider.loginKind === CloudLoginKind.WebviewToken"
            class="flex flex-col gap-2"
          >
            <button
              v-if="supportsWebviewLogin(selectedProvider)"
              type="button"
              :class="modalPrimaryBtnClass"
              :disabled="webviewLoginBusy"
              @click="openWebviewLoginWindow"
            >
              {{ webviewLoginBusy ? t('cloud.webviewLoginWaiting') : t('cloud.webviewLoginButton') }}
            </button>
            <p
              v-if="supportsWebviewLogin(selectedProvider)"
              :class="modalHintClass"
              class="text-center"
            >
              {{ t('cloud.webviewLoginDivider') }}
            </p>
            <p :class="modalHintClass">
              {{ t('cloud.tokenLoginHint', { name: selectedProvider.displayName }) }}
            </p>
            <textarea
              v-model="tokenInput"
              :placeholder="t('cloud.tokenLoginPlaceholder')"
              :aria-label="t('cloud.tokenLoginHint', { name: selectedProvider.displayName })"
              :class="modalInputClass"
              class="h-24 resize-none font-mono break-all"
              spellcheck="false"
            ></textarea>
          </div>

          <!-- webviewCookie 范式：窗口登录直连（夸克/UC），粘贴兜底 -->
          <div
            v-else-if="selectedProvider.loginKind === CloudLoginKind.WebviewCookie"
            class="flex flex-col gap-2"
          >
            <button
              v-if="supportsWebviewLogin(selectedProvider)"
              type="button"
              :class="modalPrimaryBtnClass"
              :disabled="webviewLoginBusy"
              @click="openWebviewLoginWindow"
            >
              {{ webviewLoginBusy ? t('cloud.webviewLoginWaiting') : t('cloud.webviewLoginButton') }}
            </button>
            <p
              v-if="supportsWebviewLogin(selectedProvider)"
              :class="modalHintClass"
              class="text-center"
            >
              {{ t('cloud.webviewLoginDivider') }}
            </p>
            <p :class="modalHintClass">{{ t('cloud.cookieLoginHint') }}</p>
            <textarea
              v-model="cookieInput"
              :placeholder="t('cloud.cookieLoginPlaceholder')"
              :aria-label="t('cloud.cookieLoginHint')"
              :class="modalInputClass"
              class="h-24 resize-none font-mono break-all"
              spellcheck="false"
            ></textarea>
          </div>

          <!-- 账密 / 短信表单 -->
          <form
            v-else-if="selectedProvider.loginKind === CloudLoginKind.HttpPassword || selectedProvider.loginKind === CloudLoginKind.SmsPassword"
            class="flex flex-col gap-3"
            @submit.prevent="submitLogin"
          >
            <!-- 双通道切换（表单 + Cookie 粘贴兜底，如 139） -->
            <div
              v-if="supportsBothBindModes(selectedProvider)"
              class="flex gap-2"
            >
              <button
                type="button"
                :class="selectChipClass(bindFormMode === 'fields')"
                @click="bindFormMode = 'fields'"
              >
                {{ t('cloud.accountLogin') }}
              </button>
              <button
                type="button"
                :class="selectChipClass(bindFormMode === 'cookie')"
                @click="bindFormMode = 'cookie'"
              >
                {{ t('cloud.cookieLogin') }}
              </button>
            </div>

            <!-- 表单通道：按 loginFields 动态渲染；optional 字段默认折叠 -->
            <template v-if="bindFormMode === 'fields'">
              <template v-for="f in selectedProvider.loginFields" :key="f.key">
                <button
                  v-if="fieldCollapsed(f)"
                  type="button"
                  :class="selectChipClass(false)"
                  class="self-start"
                  @click="loginExpanded[f.key] = true"
                >
                  {{ f.switchLabel }}
                </button>
                <div v-else class="flex flex-col gap-1.5">
                  <label :class="modalLabelClass" :for="`cloud-login-${f.key}`">{{ f.label }}</label>
                  <input
                    :id="`cloud-login-${f.key}`"
                    v-model="loginValues[f.key]"
                    :type="f.obscure ? 'password' : f.isPhone ? 'tel' : 'text'"
                    :inputmode="f.isSmsCode ? 'numeric' : undefined"
                    :placeholder="f.label"
                    :aria-label="f.label"
                    :class="modalInputClass"
                    autocomplete="off"
                  >
                  <button
                    v-if="f.isSmsCode"
                    type="button"
                    :class="selectChipClass(false)"
                    class="mt-1 shrink-0 self-start disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="smsCooldown > 0"
                    @click="sendSms"
                  >
                    {{ smsCooldown > 0 ? t('cloud.smsResendIn', { s: smsCooldown }) : t('cloud.sendSms') }}
                  </button>
                  <button
                    v-if="f.collapseLabel"
                    type="button"
                    class="self-start text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                    @click="collapseField(f)"
                  >
                    {{ f.collapseLabel }}
                  </button>
                </div>
              </template>
            </template>

            <!-- Cookie 粘贴通道（兜底） -->
            <template v-else>
              <p :class="modalHintClass">{{ t('cloud.cookieLoginHint') }}</p>
              <textarea
                v-model="cookieInput"
                :placeholder="t('cloud.cookieLoginPlaceholder')"
                :aria-label="t('cloud.cookieLoginHint')"
                :class="modalInputClass"
                class="h-24 resize-none font-mono break-all"
                spellcheck="false"
              ></textarea>
            </template>
          </form>

          <!-- OAuth 授权登录（如百度）：与其他盘统一双通道结构——
               顶部主按钮开内嵌授权窗（回调 code 自动回传），Cookie
               粘贴为兜底通道（底部「登录」提交） -->
          <div v-else-if="selectedProvider.loginKind === CloudLoginKind.QrCode" class="flex flex-col gap-2">
            <button
              type="button"
              :class="modalPrimaryBtnClass"
              :disabled="oauthBusy"
              @click="openAuthorizePage"
            >
              {{ oauthBusy ? t('cloud.webviewLoginWaiting') : t('cloud.webviewLoginButton') }}
            </button>
            <!-- 内置网页登录（实验）：移动 UA 窗内登录网页版，原生抓
                 BDUSS 走 Cookie 轨——绕开 OAuth 轨的沙箱下载限制 -->
            <button
              v-if="supportsWebviewLogin(selectedProvider)"
              type="button"
              :class="selectChipClass(false)"
              class="self-start"
              :disabled="webviewLoginBusy"
              @click="openWebviewLoginWindow"
            >
              {{ webviewLoginBusy ? t('cloud.webviewLoginWaiting') : t('cloud.baiduWebviewLoginButton') }}
            </button>
            <p :class="modalHintClass" class="text-center">{{ t('cloud.webviewLoginDivider') }}</p>
            <p :class="modalHintClass">{{ t('cloud.baiduCookieHint') }}</p>
            <textarea
              v-model="cookieInput"
              :placeholder="t('cloud.baiduCookiePlaceholder')"
              :aria-label="t('cloud.baiduCookieHint')"
              :class="modalInputClass"
              class="h-20 resize-none font-mono break-all"
              spellcheck="false"
            ></textarea>
          </div>
        </div>

        <div class="flex flex-col gap-3 px-4 py-3 sm:flex-row-reverse bg-gray-50/50 dark:bg-white/5">
          <button
            type="button"
            :class="modalPrimaryBtnClass"
            :disabled="bindSubmitDisabled"
            @click="bindSubmit"
          >
            {{ t('cloud.submitLogin') }}
          </button>
          <button type="button" :class="modalCancelBtnClass" @click="closeBindDialog">
            {{ t('cloud.cancel') }}
          </button>
        </div>
      </div>
    </DialogSurface>

    <ModernModal
      :visible="unbindConfirmShown"
      :title="t('cloud.unbindConfirmTitle')"
      :content="unbindConfirmText"
      type="danger"
      :confirm-text="t('cloud.unbindAction')"
      @confirm="confirmUnbind"
      @cancel="unbindConfirmShown = false"
    />
  </section>
</template>

<style scoped>
/* 与 SettingsAudioOutput 的歌词同步补偿同款折叠交互样式 */
.desktop-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px;
  text-align: left;
  transition: background-color 160ms ease;
}

.desktop-setting-row:hover {
  background: rgba(255, 255, 255, 0.4);
}

html.dark .desktop-setting-row:hover {
  background: rgba(255, 255, 255, 0.1);
}

.settings-expand-panel {
  margin-top: 2px;
  padding: 0;
}

.settings-pop-panel-enter-active,
.settings-pop-panel-leave-active {
  transition:
    opacity 220ms ease,
    transform 240ms ease,
    max-height 240ms ease;
  transform-origin: top center;
  overflow: hidden;
}

.settings-pop-panel-enter-from,
.settings-pop-panel-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.97);
  max-height: 0;
}

/* 网盘段内容比歌词补偿高（长目录列表），放大上限避免动画期间裁剪 */
.settings-pop-panel-enter-to,
.settings-pop-panel-leave-from {
  opacity: 1;
  transform: translateY(0) scale(1);
  max-height: 2400px;
}

.settings-dropdown-enter-active,
.settings-dropdown-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
  transform-origin: top right;
}

.settings-dropdown-enter-from,
.settings-dropdown-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.96);
}
</style>
