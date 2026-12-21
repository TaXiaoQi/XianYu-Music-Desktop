import { computed, onUnmounted, ref } from 'vue';
import { useToast } from '../../../composables/toast';
import {
  analyzeApplicationLogs,
  formatApplicationLogExport,
  useApplicationLogs,
} from '../../../services/applicationLogger';
import { getStoredAuth } from '../../../services/auth/authService';
import { submitFeedback } from '../../../services/domain/usageStats';
import {
  FEEDBACK_ATTACHMENTS_TOO_LARGE_MESSAGE,
  FEEDBACK_MAX_ATTACHMENTS,
  FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS,
  feedbackAttachmentsPayloadChars,
  fileToFeedbackDataUrl,
} from '../../../services/domain/feedbackAttachments';
import { errorText } from '../../../services/tauri/invoke';

/** 问题反馈表单：内容/类型、日志附带、附件压缩与提交、完成弹窗。 */
export function useFeedbackComposer() {
  const { showToast } = useToast();
  const { entries } = useApplicationLogs();

  const feedbackType = ref<'problem' | 'suggestion' | 'beta'>('problem');
  const feedbackContent = ref('');
  const submittingFeedback = ref(false);
  const feedbackAuth = ref(getStoredAuth());
  const attachAllLogs = ref(true);
  const feedbackImages = ref<string[]>([]);
  const maxFeedbackImages = FEEDBACK_MAX_ATTACHMENTS;
  const feedbackImageInput = ref<HTMLInputElement | null>(null);
  const compressingImage = ref(false);
  // 重新选择文件或组件卸载后推进 epoch，让旧的压缩循环在 await 后尽快退出。
  let feedbackImageEpoch = 0;
  onUnmounted(() => {
    feedbackImageEpoch++;
  });
  const showDoneDialog = ref(false);
  const doneMessage = ref('');
  const openDoneDialog = (msg: string) => {
    doneMessage.value = msg;
    showDoneDialog.value = true;
  };
  const closeDoneDialog = () => {
    showDoneDialog.value = false;
  };

  const refreshFeedbackAuth = () => {
    feedbackAuth.value = getStoredAuth();
  };
  const isFeedbackLoggedIn = computed(() => !!feedbackAuth.value?.user?.ciyuanxi_id);

  const hasAnyLogs = computed(() => entries.value.length > 0);

  const triggerFeedbackImageSelect = () => {
    feedbackImageInput.value?.click();
  };

  const onFeedbackImageChange = async (event: Event) => {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    const remaining = maxFeedbackImages - feedbackImages.value.length;
    if (remaining <= 0) {
      showToast(`最多上传 ${maxFeedbackImages} 个附件`, 'error');
      return;
    }
    if (files.length > remaining) {
      showToast(`最多还能上传 ${remaining} 个附件`, 'error');
    }
    const epoch = ++feedbackImageEpoch;
    const isCurrent = () => epoch === feedbackImageEpoch;
    compressingImage.value = true;
    try {
      for (const file of files) {
        if (!isCurrent()) return;
        if (feedbackImages.value.length >= maxFeedbackImages) break;
        try {
          const dataUrl = await fileToFeedbackDataUrl(file);
          if (!isCurrent()) return;
          if (
            feedbackAttachmentsPayloadChars(feedbackImages.value) + dataUrl.length >
            FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS
          ) {
            showToast(FEEDBACK_ATTACHMENTS_TOO_LARGE_MESSAGE, 'error');
            break;
          }
          feedbackImages.value.push(dataUrl);
        } catch (error: unknown) {
          if (!isCurrent()) return;
          showToast(errorText(error) || '附件处理失败', 'error');
        }
      }
    } finally {
      if (isCurrent()) compressingImage.value = false;
    }
  };

  const removeFeedbackImage = (index: number) => {
    feedbackImages.value.splice(index, 1);
  };

  const submitUserFeedback = async () => {
    if (submittingFeedback.value || compressingImage.value) return;

    const content = feedbackContent.value.trim();
    const title = feedbackType.value === 'suggestion' ? '功能建议' : feedbackType.value === 'beta' ? '内测申请' : '问题反馈';

    if (!content) {
      showToast('请填写反馈内容', 'error');
      return;
    }
    if (content.length > 1000) {
      showToast('内容不能超过 1000 字', 'error');
      return;
    }

    submittingFeedback.value = true;
    try {
      let allLogsText: string | undefined;
      if (feedbackType.value === 'problem' && attachAllLogs.value) {
        const analysis = analyzeApplicationLogs(entries.value);
        allLogsText = formatApplicationLogExport(entries.value, 'all', analysis);
      }
      await submitFeedback(title, content, {
        feedbackType: feedbackType.value,
        allLogs: allLogsText,
        images: feedbackImages.value.length > 0 ? [...feedbackImages.value] : undefined,
      });
      openDoneDialog(feedbackType.value === 'beta' ? '申请已提交，请留意审核结果' : '反馈已提交，感谢您的支持');
      feedbackContent.value = '';
      feedbackImages.value = [];
      attachAllLogs.value = true;
    } catch (error: unknown) {
      const msg = errorText(error);
      if (msg.includes('正在审核')) {
        openDoneDialog(msg);
      } else {
        showToast(`提交失败：${msg}`, 'error');
      }
    } finally {
      submittingFeedback.value = false;
    }
  };

  return {
    feedbackType,
    feedbackContent,
    submittingFeedback,
    attachAllLogs,
    feedbackImages,
    maxFeedbackImages,
    feedbackImageInput,
    compressingImage,
    showDoneDialog,
    doneMessage,
    closeDoneDialog,
    refreshFeedbackAuth,
    isFeedbackLoggedIn,
    hasAnyLogs,
    triggerFeedbackImageSelect,
    onFeedbackImageChange,
    removeFeedbackImage,
    submitUserFeedback,
  };
}
