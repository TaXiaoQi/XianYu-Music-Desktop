import { ref, type Ref } from 'vue';
import { useToast } from '../../../composables/toast';
import { getMyFeedback, type MyFeedbackItem } from '../../../services/domain/usageStats';
import { errorText } from '../../../services/tauri/invoke';

interface UseMyFeedbackOptions {
  isFeedbackLoggedIn: Ref<boolean>;
}

/** 我的反馈列表、处理状态展示与附件图片查看器。 */
export function useMyFeedback(options: UseMyFeedbackOptions) {
  const { showToast } = useToast();

  const showMyFeedback = ref(false);
  const myFeedbackList = ref<MyFeedbackItem[]>([]);
  const loadingMyFeedback = ref(false);
  const fbViewerVisible = ref(false);
  const fbViewerList = ref<string[]>([]);
  const fbViewerIndex = ref(0);

  const openMyFeedback = async () => {
    if (!options.isFeedbackLoggedIn.value) {
      showToast('请先登录后再查看反馈', 'error');
      return;
    }
    showMyFeedback.value = true;
    loadingMyFeedback.value = true;
    try {
      myFeedbackList.value = await getMyFeedback();
    } catch (error: unknown) {
      showToast(`获取反馈失败：${errorText(error)}`, 'error');
    } finally {
      loadingMyFeedback.value = false;
    }
  };

  const closeMyFeedback = () => {
    if (loadingMyFeedback.value) return;
    showMyFeedback.value = false;
  };

  const openFbViewer = (imgs: string[], index: number) => {
    fbViewerList.value = imgs;
    fbViewerIndex.value = index;
    fbViewerVisible.value = true;
  };
  const closeFbViewer = () => {
    fbViewerVisible.value = false;
    fbViewerList.value = [];
  };
  const fbViewerPrev = () => {
    if (fbViewerList.value.length === 0) return;
    fbViewerIndex.value = (fbViewerIndex.value - 1 + fbViewerList.value.length) % fbViewerList.value.length;
  };
  const fbViewerNext = () => {
    if (fbViewerList.value.length === 0) return;
    fbViewerIndex.value = (fbViewerIndex.value + 1) % fbViewerList.value.length;
  };
  const fbStackStyle = (i: number, total: number): Record<string, string> => {
    if (total <= 1) return {};
    const offset = Math.min(i, 3) * 5;
    return {
      left: `${offset}px`,
      top: `${offset}px`,
      zIndex: String(total - i),
    };
  };

  const myFeedbackStatusLabel = (status: string): { text: string; cls: string } => {
    switch (status) {
      case 'pending':
        return { text: '已发送', cls: 'fb-status-pending' };
      case 'processing':
        return { text: '处理中', cls: 'fb-status-processing' };
      case 'resolved':
        return { text: '已处理', cls: 'fb-status-resolved' };
      case 'rejected':
        return { text: '已拒绝', cls: 'fb-status-rejected' };
      default:
        return { text: status, cls: '' };
    }
  };

  const myFeedbackTypeLabel = (type: string): string => {
    return type === 'suggestion' ? '功能建议' : type === 'beta' ? '内测申请' : '问题反馈';
  };

  return {
    showMyFeedback,
    myFeedbackList,
    loadingMyFeedback,
    fbViewerVisible,
    fbViewerList,
    fbViewerIndex,
    openMyFeedback,
    closeMyFeedback,
    openFbViewer,
    closeFbViewer,
    fbViewerPrev,
    fbViewerNext,
    fbStackStyle,
    myFeedbackStatusLabel,
    myFeedbackTypeLabel,
  };
}
