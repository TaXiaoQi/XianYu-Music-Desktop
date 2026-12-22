// 鉴权异常弹窗端口（依赖倒置）：
// stores/auth 需要展示封禁/登录失效弹窗，但状态层不得依赖 composables 层的对话框实现。
// 由应用装配层（main.ts）注册 useBanDialog 的真实实现；未注册时静默不弹窗（返回 false）。
export type AuthBanType = 'account' | 'device';

export interface AuthBanDialogMeta {
  ciyuanxiId: string;
  nickname: string;
}

export interface AuthPromptPort {
  showBanDialog(
    banType: AuthBanType,
    reason: string,
    meta?: AuthBanDialogMeta,
    options?: { debug?: boolean },
  ): Promise<boolean>;
  showSessionExpiredDialog(reason?: string): Promise<boolean>;
}

const fallbackPort: AuthPromptPort = {
  showBanDialog: async () => false,
  showSessionExpiredDialog: async () => false,
};

let port: AuthPromptPort = fallbackPort;

export function registerAuthPromptPort(next: AuthPromptPort): void {
  port = next;
}

export const authPromptPort: AuthPromptPort = {
  showBanDialog: (banType, reason, meta, options) =>
    port.showBanDialog(banType, reason, meta, options),
  showSessionExpiredDialog: (reason) => port.showSessionExpiredDialog(reason),
};
