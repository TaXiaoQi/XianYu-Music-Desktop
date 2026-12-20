import { nextTick, onMounted, onScopeDispose, ref, watch, type Ref } from 'vue';

/**
 * 设置页行内下拉：fixed 定位跟随触发按钮（避免被 overflow-hidden 分组裁切），
 * 统一处理触发按钮登记、越界翻转、外部点击关闭以及展开后的限高滚动。
 */
export function useSettingsInlineDropdown<T extends string>() {
  const openId = ref<T | null>(null) as Ref<T | null>;
  const panelRef = ref<HTMLElement | null>(null);
  const panelStyle = ref<Record<string, string>>({});
  const triggerEls = new Map<T, HTMLElement>();

  const registerTrigger = (id: T, el: unknown) => {
    if (el instanceof HTMLElement) triggerEls.set(id, el);
    else triggerEls.delete(id);
  };

  function updatePosition() {
    const id = openId.value;
    const trigger = id ? triggerEls.get(id) : null;
    const panel = panelRef.value;
    if (!trigger || !panel) return;

    const rect = trigger.getBoundingClientRect();
    // 与设置页行内下拉标准一致：面板宽度跟随触发器（内容更宽时以内容为准，下限 176px），
    // 右缘与触发器对齐，避免面板比触发器窄的观感。
    // 宽度先取整再参与 left 计算：首次定位与后续重定位口径一致，避免面板轻微横移
    const panelWidth = Math.round(Math.max(rect.width, panel.offsetWidth, 176));
    const panelHeight = panel.offsetHeight;
    const gap = 6;
    const viewportPadding = 12;

    let left = rect.right - panelWidth;
    left = Math.min(Math.max(left, viewportPadding), window.innerWidth - panelWidth - viewportPadding);

    const fitsBelow = rect.bottom + gap + panelHeight <= window.innerHeight - viewportPadding;
    const top = fitsBelow
      ? rect.bottom + gap
      : Math.max(viewportPadding, rect.top - panelHeight - gap);

    panelStyle.value = {
      left: `${left}px`,
      top: `${top}px`,
      width: `${panelWidth}px`,
    };
  }

  const toggle = (id: T) => {
    openId.value = openId.value === id ? null : id;
    if (openId.value) {
      nextTick(updatePosition);
    }
  };

  const close = () => {
    openId.value = null;
  };

  function handleOutsideClick(event: MouseEvent) {
    if (!openId.value || !panelRef.value) return;
    const target = event.target as Node;
    if (panelRef.value.contains(target)) return;
    const trigger = triggerEls.get(openId.value);
    if (trigger?.contains(target)) return;
    openId.value = null;
  }

  function handleViewportChange(event?: Event) {
    if (!openId.value) return;
    // 面板自身内容滚动不重定位：捕获阶段会收到面板内部 scroll 事件，
    // 此时重定位会因滚动条出现/亚像素取整让面板整体轻微横移
    if (event?.target instanceof Node && panelRef.value?.contains(event.target)) return;
    updatePosition();
  }

  // 超过 5 项时面板限高滚动，并在展开时把当前选中项滚入可视区
  watch(openId, async (id) => {
    if (!id) return;
    await nextTick();
    const panel = panelRef.value;
    if (!panel) return;
    const items = panel.querySelectorAll<HTMLElement>('.settings-inline-dropdown-item');
    if (items.length > 5) {
      panel.style.maxHeight = `${items[0].offsetHeight * 5}px`;
    } else {
      panel.style.maxHeight = '';
    }
    // 限高后高度变了，重新定位一次：首次定位按未限高的全量高度算的 top 会让面板悬空
    updatePosition();
    panel.querySelector('.settings-inline-dropdown-item.is-active')
      ?.scrollIntoView({ block: 'nearest' });
  });

  onMounted(() => {
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
  });

  onScopeDispose(() => {
    window.removeEventListener('mousedown', handleOutsideClick);
    window.removeEventListener('resize', handleViewportChange);
    window.removeEventListener('scroll', handleViewportChange, true);
  });

  return {
    openId,
    panelRef,
    panelStyle,
    registerTrigger,
    toggle,
    close,
    updatePosition,
  };
}
