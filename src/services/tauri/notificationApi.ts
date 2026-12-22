// 系统通知薄封装：包装 @tauri-apps/plugin-notification，统一权限申请与静默降级。
// 通知是辅助通道（应用未聚焦/用户可能错过界面提示时才发），任何失败只
// console.warn 不上抛，避免影响播放等主流程。仅用于有意义的事件提醒，
// 勿在后台循环高频调用，防止打扰用户。
import {
  isPermissionGranted as pluginIsPermissionGranted,
  requestPermission as pluginRequestPermission,
  sendNotification as pluginSendNotification,
} from '@tauri-apps/plugin-notification';

// 通知文案本地化由应用装配层（main.ts）注入，tauri 服务层不依赖 features/i18n
let notificationTextTransform: (text: string) => string = (text) => text;

function setNotificationTextTransform(transform: (text: string) => string): void {
  notificationTextTransform = transform;
}

/** 查询通知权限是否已授予（macOS 需系统「设置 → 通知」授权） */
async function isPermissionGranted(): Promise<boolean> {
  try {
    return await pluginIsPermissionGranted();
  } catch (error) {
    console.warn('[notification] 查询通知权限失败:', error);
    return false;
  }
}

/** 申请通知权限（macOS 首次会弹系统授权框），返回申请后是否已授予 */
async function requestPermission(): Promise<boolean> {
  try {
    const status = await pluginRequestPermission();
    return status === 'granted';
  } catch (error) {
    console.warn('[notification] 申请通知权限失败:', error);
    return false;
  }
}

/** 发送系统通知：权限未授予时自动申请一次；仍无权限或发送失败则静默跳过 */
async function sendNotification(title: string, body: string): Promise<void> {
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      granted = await requestPermission();
    }
    if (!granted) {
      console.warn('[notification] 未授予通知权限，跳过通知:', title);
      return;
    }
    // 系统通知不经过页面 DOM，observer 翻译不到；在发送前做语言感知翻译。
    pluginSendNotification({
      title: notificationTextTransform(title),
      body: notificationTextTransform(body),
    });
  } catch (error) {
    console.warn('[notification] 发送通知失败:', error);
  }
}

export const notificationApi = {
  isPermissionGranted,
  requestPermission,
  sendNotification,
  setNotificationTextTransform,
};
