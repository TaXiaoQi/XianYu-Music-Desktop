import { tauriInvoke } from './invoke';
import type { AirPlayDevicePayload, AirPlayStatePayload, DlnaMediaPayload } from './contracts';

export type { AirPlayDevicePayload, AirPlayStatePayload } from './contracts';

/** AirPlay v1 (RAOP) 音频投屏 API（命令名与 Rust airplay/commands.rs 一一对应）。 */
export const airplayApi = {
  searchDevices: (timeoutMs = 2500): Promise<AirPlayDevicePayload[]> =>
    tauriInvoke('airplay_search_devices', { timeoutMs }),
  connect: (device: AirPlayDevicePayload): Promise<void> =>
    tauriInvoke('airplay_connect', { device }),
  disconnect: (): Promise<void> => tauriInvoke('airplay_disconnect', undefined),
  castSetUri: (args: {
    media: DlnaMediaPayload;
    title: string;
    artist: string;
    durationMs: number;
  }): Promise<void> => tauriInvoke('airplay_cast_set_uri', args),
  play: (): Promise<void> => tauriInvoke('airplay_play', undefined),
  pause: (): Promise<void> => tauriInvoke('airplay_pause', undefined),
  stop: (): Promise<void> => tauriInvoke('airplay_stop', undefined),
  seek: (secs: number): Promise<void> => tauriInvoke('airplay_seek', { secs }),
  setVolume: (percent: number): Promise<void> =>
    tauriInvoke('airplay_set_volume', { percent }),
  getState: (): Promise<AirPlayStatePayload> =>
    tauriInvoke('airplay_get_state', undefined),
  /** 全部会话状态（多房间）。 */
  getStates: (): Promise<AirPlayStatePayload[]> =>
    tauriInvoke('airplay_get_states', undefined),
  /** 断开指定设备会话（多房间单设备断开）。 */
  disconnectDevice: (deviceId: string): Promise<void> =>
    tauriInvoke('airplay_disconnect_device', { deviceId }),
};
