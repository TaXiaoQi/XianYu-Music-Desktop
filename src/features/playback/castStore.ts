import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import {
  dlnaApi,
  isDlnaRemotePath,
  type DlnaDevicePayload,
  type DlnaMediaPayload,
} from '../../services/tauri/dlnaApi';
import { airplayApi } from '../../services/tauri/airplayApi';
import type { AirPlayDevicePayload } from '../../services/tauri/contracts';
import { usePlaybackStore } from '../../stores/playback';
import { useSettingsStore } from '../../stores/settings/store';
import { useCoverCache } from '../../composables/useCoverCache';
import { useToast } from '../../composables/toast';

export interface DmrCommandPayload {
  type: 'loadUri' | 'play' | 'pause' | 'stop' | 'seek' | 'setVolume' | 'setMute';
  uri?: string;
  title?: string;
  artist?: string;
  album?: string;
  duration_ms?: number;
  secs?: number;
  percent?: number;
  on?: boolean;
}

const TTL_REFRESH_MS = 8.5 * 60 * 1000;
const POLL_INTERVAL_MS = 1000;
/** AirPlay 连接握手确认：200ms 轮询、5s 超时（握手在会话线程异步执行）。 */
const AIRPLAY_HANDSHAKE_POLL_MS = 200;
const AIRPLAY_HANDSHAKE_TIMEOUT_MS = 5000;

/** 投屏目标类型。 */
export type CastKind = 'dlna' | 'airplay';

/** 统一设备列表项（弹窗分组渲染用）。 */
export interface CastListItem {
  key: string;
  kind: CastKind;
  name: string;
  sub: string;
  dlna?: DlnaDevicePayload;
  airplay?: AirPlayDevicePayload;
}

interface CastMediaInfo {
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  isRemote: boolean;
  url: string;
  headers: Record<string, string>;
  resolvedAtMs: number;
  token: string;
}

export const useDlnaCastStore = defineStore('dlnaCast', () => {
  const playbackStore = usePlaybackStore();
  const { peekCoverUrl, peekCoverPath } = useCoverCache();
  const { showToast } = useToast();

  // ---------------- 发送端（DMC）状态 ----------------
  const phase = ref<'idle' | 'scanning' | 'connecting' | 'casting'>('idle');
  const devices = ref<DlnaDevicePayload[]>([]);
  const airplayDevices = ref<AirPlayDevicePayload[]>([]);
  const device = ref<DlnaDevicePayload | null>(null);
  /** AirPlay 主设备（首个选中，兼容旧展示逻辑）。 */
  const airplayDevice = ref<AirPlayDevicePayload | null>(null);
  /** AirPlay 多房间选中集合（异设备并存，同设备重复点按断开）。 */
  const airplaySelectedIds = ref<string[]>([]);
  const targetType = ref<CastKind | null>(null);
  const lastError = ref('');
  const tvPosition = ref(0);
  const tvDuration = ref(0);
  const tvState = ref('STOPPED');

  // ---------------- 接收端（DMR）状态 ----------------
  const rendererRunning = ref(false);
  const rendererName = ref('');
  const rendererPort = ref(0);

  const isCasting = computed(() => phase.value === 'casting'
    && (device.value !== null || airplaySelectedIds.value.length > 0));

  /** 统一设备列表（DLNA + AirPlay 合并，弹窗分组渲染）。 */
  const castTargets = computed<CastListItem[]>(() => [
    ...devices.value.map(d => ({
      key: `dlna:${d.udn}`,
      kind: 'dlna' as const,
      name: d.friendly_name,
      sub: d.model_name || 'DLNA 设备',
      dlna: d,
    })),
    ...airplayDevices.value.map(d => ({
      key: `airplay:${d.id}`,
      kind: 'airplay' as const,
      name: d.name,
      sub: `AirPlay · ${d.ip}`,
      airplay: d,
    })),
  ]);

  const castTargetName = computed(() => {
    if (targetType.value !== 'airplay') return device.value?.friendly_name ?? '';
    if (airplaySelectedIds.value.length === 0) return '';
    const names = airplaySelectedIds.value.map(id =>
      airplayDevices.value.find(d => d.id === id)?.name ?? id);
    return names.length > 1 ? `${names[0]} 等 ${names.length} 台` : names[0];
  });

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let lastPollAt = 0;
  let consecutiveErrors = 0;
  let currentCast: CastMediaInfo | null = null;
  let dmrUnlisten: UnlistenFn | null = null;
  let initialized = false;

  // ---------------- 设备发现 ----------------

  async function scanDevices(timeoutMs = 2500): Promise<number> {
    const prevPhase = phase.value;
    if (prevPhase === 'idle') phase.value = 'scanning';
    try {
      const [dlna, airplay] = await Promise.allSettled([
        dlnaApi.searchDevices(timeoutMs),
        airplayApi.searchDevices(timeoutMs),
      ]);
      devices.value = dlna.status === 'fulfilled' ? dlna.value : [];
      airplayDevices.value = airplay.status === 'fulfilled' ? airplay.value : [];
      return devices.value.length + airplayDevices.value.length;
    } finally {
      if (phase.value === 'scanning') phase.value = prevPhase;
    }
  }

  // ---------------- 媒体载荷 ----------------

  function buildMediaPayload(cast: CastMediaInfo): DlnaMediaPayload {
    if (cast.isRemote) {
      return {
        kind: 'remote',
        url: cast.url,
        headers: cast.headers,
        resolved_at_ms: cast.resolvedAtMs,
      };
    }
    return { kind: 'local', path: cast.url };
  }

  function buildCoverPayload(cover: string): DlnaMediaPayload | null {
    const trimmed = (cover || '').trim();
    if (!trimmed) return null;
    if (isDlnaRemotePath(trimmed)) return { kind: 'cover', url: trimmed };
    // 本地封面/缩略图文件：经本机 httpd 代理成 albumArtURI 给渲染端
    if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
      return { kind: 'local', path: trimmed };
    }
    return null;
  }

  // 歌词原文直传：非空才注册载荷（经本机 httpd 伺服，DIDL 携带 xianyu:lyric 地址）
  function buildLyricPayload(text: string): DlnaMediaPayload | null {
    const trimmed = (text || '').trim();
    return trimmed ? { kind: 'lyric', text: trimmed } : null;
  }

  /// 投递封面源：优先本地缩略图文件（httpd 直接读盘），其次 http 封面 URL。
  /// 不能用 peekCoverUrl——它返回 UI 层 loopback 缓存地址，Rust 端自抓会拿空。
  function castCoverSource(path: string): string {
    const raw = peekCoverPath(path) || peekCoverUrl(path) || '';
    // convertFileSrc 产生的 asset 协议地址只有 webview 能解析，Rust httpd
    // 抓不到，投出去就是坏封面，宁可不给让渲染端走占位图
    if (!raw || /^https?:\/\/asset\.localhost\//i.test(raw) || raw.startsWith('asset://')) {
      return '';
    }
    return raw;
  }

  /// 可直接投递的路径：http(s) 直链或本地文件。
  /// 插件Scheme（需解析+防盗链头）只有播放流程里才拿得到直链与头，这里跳过，
  /// 由用户点歌时的常规投递路由处理。
  function isCastablePath(path: string): boolean {
    if (isDlnaRemotePath(path)) return true;
    return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
  }

  // ---------------- 连接 / 断开 ----------------

  async function castFromPlayAudio(options: {
    path: string;
    title: string;
    artist: string;
    album: string;
    cover: string;
    duration: number;
    headers?: Record<string, string> | null;
    startOffsetMs?: number;
    lyrics?: string;
  }): Promise<void> {
    if (targetType.value === 'airplay') {
      await castFromPlayAudioAirplay(options);
      return;
    }
    await castFromPlayAudioDlna(options);
  }

  async function castFromPlayAudioDlna(options: {
    path: string;
    title: string;
    artist: string;
    album: string;
    cover: string;
    duration: number;
    headers?: Record<string, string> | null;
    startOffsetMs?: number;
    lyrics?: string;
  }): Promise<void> {
    const dev = device.value;
    if (!dev) throw new Error('未连接投屏设备');
    if (!isCasting.value) phase.value = 'casting';

    const isRemote = isDlnaRemotePath(options.path);
    const info: CastMediaInfo = {
      title: options.title,
      artist: options.artist,
      album: options.album,
      durationMs: Math.max(0, Math.round((options.duration || 0) * 1000)),
      isRemote,
      url: options.path,
      headers: options.headers ?? {},
      resolvedAtMs: Date.now(),
      token: '',
    };

    const result = await dlnaApi.castSetUri({
      device: dev,
      media: buildMediaPayload(info),
      cover: buildCoverPayload(options.cover),
      lyric: buildLyricPayload(options.lyrics ?? ''),
      title: info.title,
      artist: info.artist,
      album: info.album,
      durationMs: info.durationMs,
    });
    info.token = result.media_token;
    currentCast = info;
    await dlnaApi.castPlay(dev);
    const startSec = Math.max(0, (options.startOffsetMs ?? 0) / 1000);
    if (startSec > 0.5) {
      await dlnaApi.castSeek(dev, startSec).catch(() => {});
    }
    tvPosition.value = startSec;
    tvDuration.value = info.durationMs / 1000;
    tvState.value = 'PLAYING';
    startPolling();
  }

  async function castFromPlayAudioAirplay(options: {
    path: string;
    title: string;
    artist: string;
    duration: number;
    headers?: Record<string, string> | null;
    startOffsetMs?: number;
  }): Promise<void> {
    if (airplaySelectedIds.value.length === 0) throw new Error('未连接投屏设备');
    if (!isCasting.value) phase.value = 'casting';

    const durationMs = Math.max(0, Math.round((options.duration || 0) * 1000));
    // cover/lyrics 后端不支持（RAOP 仅推音频）
    const media: DlnaMediaPayload = isDlnaRemotePath(options.path)
      ? {
          kind: 'remote',
          url: options.path,
          headers: options.headers ?? {},
          resolved_at_ms: Date.now(),
        }
      : { kind: 'local', path: options.path };
    await airplayApi.castSetUri({
      media,
      title: options.title,
      artist: options.artist,
      durationMs,
    });
    // 修正会话 playing 标志（上一曲 TrackEnded 后为 false）
    await airplayApi.play();
    const startSec = Math.max(0, (options.startOffsetMs ?? 0) / 1000);
    if (startSec > 0.5) {
      await airplayApi.seek(startSec).catch(() => {});
    }
    tvPosition.value = startSec;
    tvDuration.value = durationMs / 1000;
    tvState.value = 'PLAYING';
    startPolling();
  }

  async function connect(item: CastListItem): Promise<void> {
    if (item.kind === 'airplay' && item.airplay) {
      await connectAirplay(item.airplay);
    } else if (item.kind === 'dlna' && item.dlna) {
      await connectDlna(item.dlna);
    } else {
      throw new Error('无效的投屏目标');
    }
  }

  /** 暂停本地播放（连接接管语义，与 DLNA 一致）。 */
  async function pauseLocalForCast(): Promise<void> {
    const { playbackApi } = await import('../../services/tauri/playbackApi');
    if (playbackStore.isPlaying) {
      await playbackApi.pauseAudio().catch(() => {});
    }
  }

  async function connectDlna(dev: DlnaDevicePayload): Promise<void> {
    phase.value = 'connecting';
    device.value = dev;
    try {
      await pauseLocalForCast();
      phase.value = 'casting';
      tvPosition.value = 0;
      tvDuration.value = 0;
      tvState.value = 'NO_MEDIA_PRESENT';
      lastError.value = '';
      startPolling();
      // 连接即接管：当前有曲目就立刻续投到渲染器（携带当前进度）。
      // 否则用户此后按播放键只会给渲染器发裸 Play，渲染器无媒体不会出声。
      const song = playbackStore.currentSong;
      if (song && isCastablePath(song.path)) {
        try {
          await castFromPlayAudio({
            path: song.path,
            title: song.title || song.name,
            artist: song.artist || 'Unknown Artist',
            album: song.album || 'Unknown Album',
            cover: castCoverSource(song.path),
            duration: Math.floor(song.duration || 0),
            startOffsetMs: Math.max(0, Math.round((playbackStore.currentTime || 0) * 1000)),
            lyrics: song.lyrics_raw ?? '',
          });
        } catch (e) {
          console.warn('[dlna] 连接后续投当前曲目失败:', e);
        }
      }
    } catch (e) {
      phase.value = 'idle';
      device.value = null;
      throw e;
    }
  }

  /** AirPlay 握手确认：connect 先返回，指定设备 connected 置位后才算连上。 */
  async function waitForAirplayHandshake(deviceId: string): Promise<void> {
    const deadline = Date.now() + AIRPLAY_HANDSHAKE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const states = await airplayApi.getStates();
        if (states.some(st => st.device?.id === deviceId && st.connected)) return;
      } catch {
        /* 单次查询失败继续等（会话线程握手期间命令仍可处理） */
      }
      await new Promise(resolve => setTimeout(resolve, AIRPLAY_HANDSHAKE_POLL_MS));
    }
    throw new Error('AirPlay 握手超时');
  }

  async function connectAirplay(dev: AirPlayDevicePayload): Promise<void> {
    // 多房间：已选中再点按 = 断开该设备（其余会话不受影响）
    if (airplaySelectedIds.value.includes(dev.id)) {
      await airplayApi.disconnectDevice(dev.id).catch(() => {});
      airplaySelectedIds.value = airplaySelectedIds.value.filter(id => id !== dev.id);
      if (airplayDevice.value?.id === dev.id) {
        const next = airplayDevices.value.find(d => airplaySelectedIds.value.includes(d.id)) ?? null;
        airplayDevice.value = next;
      }
      if (airplaySelectedIds.value.length === 0) {
        await disconnect(true);
      }
      return;
    }

    phase.value = 'connecting';
    if (!airplayDevice.value) airplayDevice.value = dev;
    targetType.value = 'airplay';
    try {
      await pauseLocalForCast();
      await airplayApi.connect(dev);
      await waitForAirplayHandshake(dev.id);
      airplaySelectedIds.value = [...new Set([...airplaySelectedIds.value, dev.id])];
      phase.value = 'casting';
      lastError.value = '';
      startPolling();
      // 连接即接管：当前有曲目就立刻续投（后端广播到全部会话，新设备同起点加入）。
      const song = playbackStore.currentSong;
      if (song && isCastablePath(song.path)) {
        try {
          await castFromPlayAudio({
            path: song.path,
            title: song.title || song.name,
            artist: song.artist || 'Unknown Artist',
            album: song.album || 'Unknown Album',
            cover: '',
            duration: Math.floor(song.duration || 0),
            startOffsetMs: Math.max(0, Math.round((playbackStore.currentTime || 0) * 1000)),
          });
        } catch (e) {
          console.warn('[airplay] 连接后续投当前曲目失败:', e);
        }
      }
    } catch (e) {
      // 清理半连接会话，避免残留
      await airplayApi.disconnectDevice(dev.id).catch(() => {});
      if (airplaySelectedIds.value.length === 0) {
        phase.value = 'idle';
        airplayDevice.value = null;
        targetType.value = null;
      }
      throw e;
    }
  }

  async function disconnect(stopTv = true): Promise<void> {
    stopPolling();
    const kind = targetType.value;
    const dev = device.value;
    device.value = null;
    airplayDevice.value = null;
    airplaySelectedIds.value = [];
    targetType.value = null;
    currentCast = null;
    phase.value = 'idle';
    tvState.value = 'STOPPED';
    if (kind === 'airplay') {
      // 多房间：断开全部会话（teardown 即停推）
      await airplayApi.stop().catch(() => {});
      await airplayApi.disconnect().catch(() => {});
    } else if (dev && stopTv) {
      await dlnaApi.castStop(dev).catch(() => {});
    }
  }

  // ---------------- 遥控 ----------------

  async function castPlay(): Promise<void> {
    if (targetType.value === 'airplay') {
      await airplayApi.play().catch(() => {});
      tvState.value = 'PLAYING';
    } else if (device.value) {
      await dlnaApi.castPlay(device.value).catch(() => {});
    }
  }
  async function castPause(): Promise<void> {
    if (targetType.value === 'airplay') {
      await airplayApi.pause().catch(() => {});
      tvState.value = 'PAUSED_PLAYBACK';
    } else if (device.value) {
      await dlnaApi.castPause(device.value).catch(() => {});
    }
  }
  async function castStop(): Promise<void> {
    await disconnect(true);
  }
  async function castSeek(secs: number): Promise<void> {
    if (targetType.value === 'airplay') {
      await airplayApi.seek(Math.max(0, secs));
      tvPosition.value = Math.max(0, secs);
      lastPollAt = 0;
      await pollOnce();
      return;
    }
    if (!device.value) return;
    await dlnaApi.castSeek(device.value, Math.max(0, secs));
    lastPollAt = 0;
    await pollOnce();
  }
  async function castSetVolume(percent: number): Promise<void> {
    if (targetType.value === 'airplay') {
      await airplayApi.setVolume(Math.max(0, Math.min(100, Math.round(percent))));
      return;
    }
    if (device.value) await dlnaApi.castSetVolume(device.value, Math.round(percent));
  }

  // ---------------- 状态轮询（驱动进度条 + TTL 续投） ----------------

  function startPolling(): void {
    if (pollTimer) return;
    pollTimer = setInterval(() => { void pollOnce(); }, POLL_INTERVAL_MS);
  }

  function stopPolling(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function interpolatedPosition(): number {
    const playing = tvState.value === 'PLAYING';
    const elapsed = playing && lastPollAt > 0 ? (Date.now() - lastPollAt) / 1000 : 0;
    return tvPosition.value + elapsed;
  }

  async function pollOnce(): Promise<void> {
    if (!device.value && airplaySelectedIds.value.length === 0) {
      stopPolling();
      return;
    }
    try {
      if (targetType.value === 'airplay') {
        await pollAirplayOnce();
      } else {
        await pollDlnaOnce();
      }
    } catch {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 6) {
        stopPolling();
        phase.value = 'idle';
        device.value = null;
        airplayDevice.value = null;
        airplaySelectedIds.value = [];
        targetType.value = null;
        currentCast = null;
        tvState.value = 'STOPPED';
        showToast('投屏设备连接已断开', 'error');
      }
    }
  }

  async function pollDlnaOnce(): Promise<void> {
    const dev = device.value;
    if (!dev) return;
    const st = await dlnaApi.castGetState(dev);
    consecutiveErrors = 0;
    tvPosition.value = Math.max(0, st.position_secs);
    tvDuration.value = Math.max(0, st.duration_secs);
    tvState.value = st.state;
    lastPollAt = Date.now();

    const cast = currentCast;
    if (
      cast?.isRemote
      && cast.token
      && Date.now() - cast.resolvedAtMs > TTL_REFRESH_MS
    ) {
      const refreshed = await dlnaApi
        .updateMediaToken(cast.token, {
          kind: 'remote',
          url: cast.url,
          headers: cast.headers,
          resolved_at_ms: Date.now(),
        })
        .catch(() => false);
      if (refreshed) cast.resolvedAtMs = Date.now();
    }
  }

  async function pollAirplayOnce(): Promise<void> {
    const states = await airplayApi.getStates();
    // 清理后端已消失/死亡的会话（重连窗口宽限保留）
    const aliveIds = new Set(
      states
        .filter(st => st.device && (st.connected || st.reconnecting))
        .map(st => st.device!.id),
    );
    airplaySelectedIds.value = airplaySelectedIds.value.filter(id => aliveIds.has(id));
    if (airplaySelectedIds.value.length === 0) {
      throw new Error('airplay disconnected');
    }
    if (airplayDevice.value && !airplaySelectedIds.value.includes(airplayDevice.value.id)) {
      airplayDevice.value = airplayDevices.value.find(d => airplaySelectedIds.value.includes(d.id)) ?? null;
    }
    consecutiveErrors = 0;
    // 多房间聚合：任一 playing 即播放中，进度取最靠前的活跃会话
    const active = states.filter(st => st.device && airplaySelectedIds.value.includes(st.device.id));
    const anyPlaying = active.some(st => st.playing);
    const primary = active.find(st => st.connected) ?? active[0];
    if (primary) {
      tvPosition.value = Math.max(0, primary.positionSecs);
      tvDuration.value = Math.max(0, primary.durationSecs);
      // 映射成 DLNA 语义字符串：弹窗与进度插值逻辑零改动
      tvState.value = anyPlaying ? 'PLAYING' : 'PAUSED_PLAYBACK';
    }
    lastPollAt = Date.now();
  }

  // ---------------- 接收端（DMR） ----------------

  async function setRendererEnabled(enabled: boolean, friendlyName: string, udn: string): Promise<void> {
    if (enabled) {
      const port = await dlnaApi.enableRenderer(friendlyName, udn);
      rendererRunning.value = true;
      rendererName.value = friendlyName;
      rendererPort.value = port;
    } else {
      await dlnaApi.disableRenderer();
      rendererRunning.value = false;
      rendererPort.value = 0;
    }
  }

  const RENDERER_UDN_KEY = 'dlna.renderer.udn';
  function getRendererUdn(): string {
    try {
      let udn = localStorage.getItem(RENDERER_UDN_KEY);
      if (!udn) {
        udn = `uuid:${crypto.randomUUID()}`;
        localStorage.setItem(RENDERER_UDN_KEY, udn);
      }
      return udn;
    } catch {
      return `uuid:${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  }

  async function applyRendererSetting(): Promise<void> {
    const settingsStore = useSettingsStore();
    const enabled = settingsStore.settings.dlnaRendererEnabled;
    const name = settingsStore.settings.dlnaRendererName.trim();
    try {
      await setRendererEnabled(enabled, name, getRendererUdn());
    } catch (e) {
      console.warn('[dlna] 渲染器启停失败:', e);
      rendererRunning.value = false;
      rendererPort.value = 0;
    }
  }

  async function refreshRendererStatus(): Promise<void> {
    try {
      const st = await dlnaApi.rendererStatus();
      rendererRunning.value = st.running;
      rendererName.value = st.friendly_name;
      rendererPort.value = st.port;
    } catch {
      /* 渲染器未初始化时忽略 */
    }
  }

  // ---------------- DMR 指令分发 ----------------

  async function handleDmrCommand(cmd: DmrCommandPayload): Promise<void> {
    const { playbackApi } = await import('../../services/tauri/playbackApi');
    switch (cmd.type) {
      case 'loadUri': {
        // 控制点推来的 res URL 是本机 httpd 的 /media/{token} 地址，
        // 回查注册表落到本地文件/直链后本地播放（否则 Rust 播放器打不开 http URL）。
        const uri = (cmd.uri ?? '').trim();
        if (!isDlnaRemotePath(uri)) return;
        const payload = await dlnaApi.resolveMediaUri(uri).catch(() => null);
        const localPath = payload
          ? (payload.kind === 'local' ? payload.path : payload.kind === 'remote' ? payload.url : null)
          : null;
        if (!localPath) return;
        if (isCasting.value) await disconnect(false);
        await playbackApi.playAudio({
          path: localPath,
          title: cmd.title || 'DLNA 投放',
          artist: cmd.artist || 'Unknown Artist',
          album: cmd.album || 'Unknown Album',
          cover: '',
          duration: Math.round((cmd.duration_ms ?? 0) / 1000),
          outputMode: 'shared',
        });
        break;
      }
      case 'play':
        await playbackApi.resumeAudio();
        break;
      case 'pause':
        await playbackApi.pauseAudio();
        break;
      case 'stop':
        await playbackApi.stopAudio();
        break;
      case 'seek':
        if (typeof cmd.secs === 'number') {
          await playbackApi.seekAudio({
            time: cmd.secs,
            isPlaying: playbackStore.isPlaying,
            requestId: Date.now(),
          });
        }
        break;
      case 'setVolume':
        if (typeof cmd.percent === 'number') {
          await playbackApi.setVolume(Math.max(0, Math.min(100, cmd.percent)) / 100);
          playbackStore.volume = Math.max(0, Math.min(100, cmd.percent));
        }
        break;
      case 'setMute':
        await playbackApi.setVolume(cmd.on ? 0 : 1);
        break;
    }
  }

  // ---------------- 初始化 ----------------

  async function init(): Promise<void> {
    if (initialized) return;
    initialized = true;
    try {
      dmrUnlisten = await listen<DmrCommandPayload>('dlna:dmr-command', (event) => {
        void handleDmrCommand(event.payload).catch((e) => {
          console.warn('[dlna] DMR 指令执行失败:', e);
        });
      });
    } catch (e) {
      console.warn('[dlna] 注册 DMR 指令监听失败:', e);
    }
    await applyRendererSetting();
  }

  function dispose(): void {
    stopPolling();
    dmrUnlisten?.();
    dmrUnlisten = null;
    initialized = false;
  }

  return {
    phase,
    devices,
    airplayDevices,
    device,
    airplayDevice,
    airplaySelectedIds,
    targetType,
    lastError,
    tvPosition,
    tvDuration,
    tvState,
    rendererRunning,
    rendererName,
    rendererPort,
    isCasting,
    castTargets,
    castTargetName,
    scanDevices,
    connect,
    disconnect,
    castFromPlayAudio,
    castCoverSource,
    castPlay,
    castPause,
    castStop,
    castSeek,
    castSetVolume,
    interpolatedPosition,
    setRendererEnabled,
    applyRendererSetting,
    refreshRendererStatus,
    init,
    dispose,
  };
});
