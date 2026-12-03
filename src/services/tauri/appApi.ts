import { tauriInvoke } from './invoke';

export const appApi = {
  clearAllAppData: (confirm = true) => tauriInvoke('clear_all_app_data', { confirm }),
  clearCoverCache: () => tauriInvoke('clear_cover_cache'),
  openExternalProgram: (path: string, args: string[] = []) =>
    tauriInvoke('open_external_program', { path, args }),
  registerExternalProgram: () => tauriInvoke('register_external_program') as Promise<string>,
  consumePendingOpenPaths: () => tauriInvoke('consume_pending_open_paths'),
  consumePendingDeepLinks: () => tauriInvoke('consume_pending_deep_links'),
  openDevtools: () => tauriInvoke('open_devtools'),
  exitApp: () => tauriInvoke('exit_app'),
  getInstallLanguage: () => tauriInvoke('get_install_language'),
  setInstallLanguage: (language: string) =>
    tauriInvoke('set_install_language', { language }),
  /** mac 应用菜单栏按应用语言重建（其它平台后端 no-op） */
  setAppMenuLanguage: (language: string) =>
    tauriInvoke('set_app_menu_language', { language }),
  setLaunchOnStartup: (enabled: boolean) => tauriInvoke('set_launch_on_startup', { enabled }),
  getLaunchOnStartup: () => tauriInvoke('get_launch_on_startup'),
  setAudioFileAssociations: (enabled: string[], disabled: string[]) =>
    tauriInvoke('set_audio_file_associations', { enabled, disabled }),
  getAudioFileAssociations: () => tauriInvoke('get_audio_file_associations'),
  /** mac：设为默认音频播放器（LaunchServices，仅打包 .app 生效） */
  setMacosDefaultAudioPlayer: () => tauriInvoke('set_macos_default_audio_player'),
  wasLaunchedAtStartup: () => tauriInvoke('was_launched_at_startup'),
};
