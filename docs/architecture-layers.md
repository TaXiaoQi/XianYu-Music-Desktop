# 桌面端前端分层与依赖约束

> 适用范围：`src/`（Vue 3 + TypeScript）。依赖方向由 ESLint `@typescript-eslint/no-restricted-imports` 守护（见 `eslint.config.js` 底部「分层依赖边界」段）；循环依赖与跨层违规由依赖图扫描核对。

## 分层模型（自底向上）

| 层 | 目录 | 职责 | 允许依赖 |
| --- | --- | --- | --- |
| L0 叶子 | `types/`、`utils/` | 纯类型、常量、无副作用纯函数（含 `utils/songKeys`、`utils/rawData`、`utils/concurrentScheduler`、`utils/pluginStyles`） | 仅 `types`（`utils` 内部可互引） |
| L1 服务 | `services/tauri/`、`services/storage/`、`services/auth/`、`services/cloud/`、`services/domain/`、`services/fallbackModules/` | IPC 契约与调用、存储、鉴权、云盘、领域规则与端口 | L0、L1 |
| L2 状态 | `stores/`（各 feature 的 Pinia store + `stores/settings/*` 设置模型 + `stores/librarySongVault` 等） | 全局共享状态；只依赖 L0/L1 与同层 store | L0、L1、L2 |
| L2.5 本地化 | `i18n/` | 多语言字典、语言切换与动态翻译 | L0、L1、L2 |
| L3 特性 | `features/<domain>/` | 与单一业务域绑定的逻辑/组合式，**运行时不得 import 其他 feature** | L0–L2.5、同 feature 内模块、共享无状态 `composables/*` |
| L4 组合式 | `composables/`（含 `playerCore`、`playerPlaylist`、`historyCollectionsActions`、`useLibraryRuntimeActions` 等跨 feature 编排） | 跨页面/跨 feature 交互编排 | L0–L3 |
| L5 视图 | `components/`、`views/` | 渲染与用户事件 | L0–L4 |
| 装配层 | `main.ts`、`App.vue`、`router/` | 应用启动、路由表、端口实现注册与全局插件装配 | 全部 |

**统一规则**：跨层 `import type` / `export type` 仅存在于编译期，不产生运行时耦合，统一允许（`allowTypeImports: true`）。

## 依赖倒置端口（底层不反向依赖上层）

| 端口 | 位置 | 真实实现注册处 |
| --- | --- | --- |
| 播放状态只读快照 `getPlaybackSnapshot()` / `registerPlaybackSnapshotProvider()` | `services/domain/playbackSnapshot.ts` | `features/playback/index.ts` |
| 路由导航 `navigatePush/Replace`、`currentRoutePath/Query`、`getNavigationRouter()` | `services/domain/navigationBridge.ts` | `router/index.ts` |
| 通知文案本地化 `setNotificationTextTransform()` | `services/tauri/notificationApi.ts` | `main.ts` |
| 平台请求头探测 `registerCoreMediaHeadersFetcher()` | `utils/mediaUrl.ts` | `services/tauri/coreMusicApi.ts` |
| 插件 ID 修复事件 `onPluginBindingHealed()` | `services/domain/pluginIdHeal.ts` | `stores/collections.ts` |
| 设置同步默认值合并 `SettingsSyncPorts.mergeWithDefaults` | `services/domain/sync/settingsSyncService.ts` | `composables/usePlaylistSyncCore.ts` |
| 鉴权异常弹窗 `authPromptPort` / `registerAuthPromptPort()` | `services/domain/authPromptPort.ts` | `main.ts`（`useBanDialog` 实现） |
| 歌词播放器预加载 `preloadLyricsPlayer()` / `registerLyricsPlayerPreloader()` | `services/domain/lyricsPlayerPreloader.ts` | `main.ts`（`components/player/amlLyricPlayerLoader`） |

## 架构现状（零运行时例外）

- **分层违规（runtime）**：`services/**`、`utils/**`、`stores/**`、`i18n/**`、`features/**` 对上层模块的反向/交叉依赖均为 **0**。
- **`composables → components/views/router`**：**0**（`pluginStyles` 下沉 `utils/`，`SyncDeleteScope` 类型下沉 `types/sync.ts`）。
- **`features ↔ features`**：运行时交叉依赖 **0**；仅保留 2 处 type-only 接口依赖（`libraryCoreActions → playerLibraryFileFacade`、`libraryDomain → playerFileManager`，编译期擦除）。
- **type-only**：`services/storage/playerStorage.ts` 已改为引用 `types/collections.ts`；`OnlineDetailContext` / `OnlineDetailRawData` / `FavoriteCollectionEntry` / `SyncSongPayload` 等类型已下沉 `types/`。
- **运行时循环依赖（文件级 SCC）**：**0**。

### 目录归位摘要

- **状态层 `src/stores/`**：`collections`、`library`（+`librarySongVault`）、`playback`、`settings/store` 及 11 个设置合并/默认值模型、`statistics`、`auth`、`onlineDetail`（+`onlineDetailRows`）、`lyricsSettings`、`ui`、`navigation`。
- **基础设施 `src/i18n/`**：原 `features/i18n` 整体迁移。
- **领域层新增**：`services/domain/qualityLadder.ts`（质量梯队 Core 优先判定）、`services/domain/settingsSectionTracker.ts` + 生成映射、`services/domain/lyricsSettingsDefaults.ts`、`services/domain/navigationBridge.ts`、`services/domain/playbackSnapshot.ts`、`services/domain/authPromptPort.ts`、`services/domain/lyricsPlayerPreloader.ts`、`services/domain/pluginCloudDelete.ts`、`services/cloud/cloudPlayContext.ts`。
- **组合式编排层**：`composables/playerCore.ts`、`playerPlaylist.ts`、`historyCollectionsActions.ts`、`playerHistoryFavorites.ts`、`useLibraryRuntimeActions.ts`、`pluginImport.ts`。
- **纯工具/类型下沉**：`utils/songKeys.ts`、`utils/rawData.ts`、`utils/concurrentScheduler.ts`、`utils/pluginStyles.ts`、`types/lyrics.ts`、`types/onlineDetail.ts`、`types/collections.ts`、`types/sync.ts`。

## 已知边界说明

- `features/*` 与 `composables/*` 之间存在双向但**无环**的依赖（features 引用 `toast`、`lyrics` 等共享组合式工具；composables 编排多个 feature），由文件级 SCC 扫描持续守护为零环。
- 新增跨 feature 协作时：状态放 `src/stores/`，共享规则放 `services/domain/`，跨 feature 编排放 `composables/`，禁止 feature 之间直接 import；如确需回调上层能力，在 `services/domain/` 定义端口并在装配层（`main.ts` / `router/index.ts` / feature `index.ts`）注册实现。
