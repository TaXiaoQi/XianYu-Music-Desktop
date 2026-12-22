<div align="center"> 
  <img src="logo.png" width="120" height="120" alt="XianYue Logo" style="border-radius: 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.15);" />

# 弦予音乐· 桌面端
## (XianYu-Music-Desktop)
 
弦予音乐的桌面端（Windows / Linux / macOS）：本地音乐库管理 + 插件化音源扩展，**VST3 / CLAP 第三方音频插件机架**、液态玻璃 UI、自研逐字歌词、桌面歌词、迷你播放器与任务栏控制条，桌面听歌的全功能形态。软件不内置音乐内容，插件由用户自行安装。
 
 [](https://tauri.app/) 
 [](https://vuejs.org/) 
 [](https://www.typescriptlang.org/) 
 [](https://www.rust-lang.org/) 
 [](https://tailwindcss.com/) 
 
[](https://github.com/TaXiaoQi/XianYu-Music-Desktop/commits/dev)
 [](https://github.com/TaXiaoQi/XianYu-Music-Desktop/stargazers)
 [](https://github.com/TaXiaoQi/XianYu-Music-Desktop/graphs/contributors)
 [](./LICENSE) 

</div>

## ✨ 功能亮点

- 🎨 **高颜值沉浸式 UI** 
 
  - **动态背景系统**：提供类似 Apple Music 的液态网格渐变效果，背景颜色可根据当前播放曲目的专辑封面色彩动态演变，同时支持静态模糊与自定义用户皮肤。 
  - **MV 电影模式**：插件 MV（B 站等）可作播放页动态视频背景，360P~4K 画质可选（默认档可设），音画频谱自动对齐起播偏移，MV 自带音轨可接管，流式缓冲边下边播。
  - **毛玻璃与美学视觉**：使用高度精致的半透明磨砂设计，与操作系统原生环境完美融合。 
  - **响应式界面排版**：经典侧边栏导航，搭配“抽屉式”播放队列设计，提供极佳的交互体验。 
- 🚀 **深度性能优化** 
 
  - **秒开防白屏**：深度定制的主窗口冷启动主题色骨架屏，避免任何初始白屏闪烁。 
  - **敏捷资源加载**：基于路由的懒加载机制与异步组件挂载，保障界面交互始终保持极高帧率。 
  - **安全并发控制**：在 Rust 后端扫描大型音乐库时，采用信号量（Semaphore）对元数据和封面处理进行节流，有效抑制 CPU 突发飙升。 
- 🛠️ **系统原生整合** 
 
  - **系统级集成**：完美支持系统媒体通知控制（Windows SMTC / Linux MPRIS / macOS 控制中心）、Windows 媒体按键响应以及系统托盘快速操作；macOS 支持 Handoff 接续播放、Spotlight 索引、系统通知、App Nap 抑制与 Services 菜单。
  - **无缝本地管理**：提供高性能的本地音频文件扫描、标签元数据读取和物理文件重命名与整理，CUE 整轨自动分割入库。
  - **高级交互体验**：自研智能边界检测的上下文菜单，禁用浏览器默认右键行为，提供真正的原生应用质感。 
  - **桌面歌词悬浮窗**：轻量化、高性能的桌面浮窗歌词，支持锁定、穿透与自定义样式。 
  - **听歌识曲**：顶部栏一键识别正在播放的外部歌曲，识别结果直达播放。
  - **DLNA 投屏**：自动发现局域网渲染设备，一键投放到电视 / 音箱。
  - **应用内自更新**：启动自动检查新版本并引导安装，商店版自动交由商店接管。
- 🎛️ **VST3 / CLAP 第三方插件机架**
  
  - **专业插件即插即用**：自动扫描系统 VST3 / CLAP 插件目录（Windows 含 `Program Files\Common Files` 标准路径），第三方混响、EQ、压缩等效果器直接挂进音频引擎。
  - **机架式串联**：多槽位按顺序串联进播放链，参数实时调节 + 配置持久化；Windows 支持弹出插件原生编辑器窗口。
- 📝 **歌词解析与文件管理** 
 
  - **全格式歌词**：支持音频文件内嵌标签歌词、同名 `.lrc` 文件解析，以及自研逐字歌词动画渲染，支持歌词点击跳转进度与音译显隐开关；自定义歌词替换规则（错字 / 谐音修正）。
  - **物理整理与库更新**：内置文件夹管理模式，支持批量重命名预览、外部音频标签编辑器与无感入库刷新。 
  - **音频工具箱**：设置内集成音频剪辑与格式转换工具。
- 🎛️ **内置音效与播放控制**
  
  - **专业音频调节**：内置多段均衡器（EQ）、变调变速、空间音效与重低音增强，支持跳过首尾静音段。
  - **独占输出**：Windows WASAPI / Linux ALSA 独占模式直连 DAC，绕过系统混音器 bit-perfect 输出。
  - **灵活播放队列**：队列拖拽重排与「下一首播放」插播，音质不可用自动切换档位，在线播放失败自动在其他音源搜索同一首歌，播放不中断。
- 🔌 **音源插件生态**
  
  - **应用内插件市场**：官方插件目录检索与一键安装，支持插件订阅更新与第三方插件备份导入（MusicFree / 洛雪 / BakaMusic 等）。
  - **WebDAV 远程音库**：挂载 WebDAV 远程目录，远程曲库扫描、流式播放与预缓存。
- ☁️ **账号、云同步与内容**
  
  - **多端数据同步**：歌单、收藏、设置、插件跨设备同步，冲突提供智能处理策略。
  - **每日推荐与听歌报告**：基于听歌记录的个性化日推，逐曲展示推荐理由，内置听歌统计报告。
  - **音源榜单与热搜**：内置榜单页动态加载各源官方排行榜；顶栏搜索框热搜词一键直达。
  - **歌曲评论**：评论区聚合网易云 / QQ / 酷狗 / 酷我 / 咪咕 / 汽水六大平台评论，插件评论兜底。
  - **歌曲下载与分享**：音质 / 格式 / 保存路径可选下载，标签封面自动嵌入；歌曲一键生成分享链接。
  - **外部歌单导入**：M3U 播放列表与网易云 / QQ / 酷我 / 酷狗歌单链接直导（兼容 lx / MusicFree 歌单格式），支持从源端拉取更新对比增删。
  - **效率与备份**：桌面迷你小窗、全局媒体快捷键、多套主题预设；JSON 备份导入导出；应用内一键反馈（可附运行日志）、公告通知与首次启动引导。

---

## 📸 界面截图

| ![首页](screenshots/首页.png)<br/>首页 | ![播放页](screenshots/播放页.png)<br/>播放页 |
|:---:|:---:|
| ![歌单页](screenshots/歌单页.png)<br/>歌单页 | ![本地音乐](screenshots/本地音乐.png)<br/>本地音乐 |
| ![收藏页](screenshots/收藏页.png)<br/>收藏页 | ![设置](screenshots/设置.png)<br/>设置 |

---

## 🛠️ 使用源码构建运行

### 环境要求

| 依赖项 | 要求 |
| ---- | ---- |
| **Node.js** | `>= 18` |
| **Rust** | Stable 最新版 |
| **Windows** | WebView2 运行时（Win11 内置） |
| **Linux** | `libwebkit2gtk-4.1-dev`、`build-essential`、`curl`、`wget`、`libssl-dev`、`libgtk-3-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libasound2-dev`（Ubuntu/Debian 包名） |
| **macOS** | Xcode Command Line Tools（`xcode-select --install`）+ `rustup target add aarch64-apple-darwin x86_64-apple-darwin` |

### 运行与调试

```bash
git clone https://github.com/ShenYichenCN/XianYu-Music-Desktop.git
cd XianYu-Music-Desktop
pnpm install
pnpm link --global   # 一次性：把 tauri 注册为全局命令（指向 scripts/tauri.js 分发器）

tauri dev     # 桌面端开发调试（自动适配 Windows / macOS / Linux）
pnpm run dev  # 仅浏览器调试前端
```

### 构建各平台安装包

- **内置 ffmpeg sidecar**：仓库已附带 Windows 版产物（`src-tauri/bin/ffmpeg-x86_64-pc-windows-msvc.exe`，约 4.7MB 精简版 audio-only ffmpeg），正常 Windows 打包无需额外步骤。仅当产物缺失或需要重编时运行（自动引导便携 MSYS2 与工具链，全程约 20-40 分钟）：

```bash
powershell -ExecutionPolicy Bypass -File scripts\ffmpeg\build-audio-ffmpeg.ps1    # 产物自动落到 src-tauri/bin/，-Force 强制重编
```

- `tauri build` 对 `externalBin`（内置 ffmpeg）强校验，`src-tauri/bin/ffmpeg-<target-triple>` 缺失会直接报错；当前仓库附带 Windows x64 与 Linux x64（gnu）产物，mac 侧产物由 CI 构建时自动拉取；Windows ARM64 产物（约 4MB）用下方脚本重编（首次自动下载 llvm-mingw 交叉工具链）：`powershell -ExecutionPolicy Bypass -File scripts\ffmpeg\build-audio-ffmpeg.ps1 -Arch arm64`

所有 Tauri 命令统一走单入口分发器 `scripts/tauri.js`（`tauri <命令> [架构]`，首次使用需 `pnpm link --global` 注册；等价写法 `pnpm run tauri <命令> [架构]`），自动适配当前平台与架构：

```bash
tauri dev                # 开发者调试（Windows / macOS / Linux 自动适配对应配置）

tauri build              # 正式版包：当前平台 x86 + arm64 一起打
tauri build x86          # 正式版包：当前平台仅 x86_64（Windows 官网版 .exe / macOS Intel / Linux x64）
tauri build arm64        # 正式版包：当前平台仅 ARM64（Windows ARM64 骁龙 X / Surface，或 macOS Apple Silicon）

tauri msix               # Windows 微软商店版（MSIX x64 + ARM64 一起打，与官网版互不影响）
tauri msix x86           # Windows 微软商店版（MSIX 仅 x64）
tauri msix arm64         # Windows 微软商店版（MSIX 仅 ARM64）
```

- Windows：x64 直接 `tauri build`；ARM64 脚本自动补齐交叉编译工具链 PATH（clang-cl / cmake）
- macOS：走 `tauri.macos.conf.json`，按目标架构 `rustup target add` + `--target`；ffmpeg sidecar 由 CI 构建时自动拉取
- Linux：复用 `scripts/build-linux.js`（在 Windows 上自动转发 WSL 构建，.deb / .rpm / .AppImage）

- 产物自动归档到 `releases/<平台>/`：`弦予音乐v<版本>-<平台>-<架构>.<扩展名>`（如 `弦予音乐v2.0.4-Desktop-X64.exe` / `弦予音乐v2.0.4-Desktop-ARM64.exe`，架构取自 Tauri 产物名，版本号取自 `version.ts`）
- ARM64 交叉编译为一次性环境投入：VS Installer 安装「MSVC v143 ARM64 生成工具」与「C++ CMake 工具」组件 + 安装 [LLVM](https://github.com/llvm/llvm-project/releases)（ring 依赖 clang-cl），`tauri build arm64` 会自动补齐 PATH
- MSIX 商店版基于 `@choochmeque/tauri-windows-bundle`；ARM64 需 `rustup target add aarch64-pc-windows-msvc`，交叉编译工具链 PATH 由 `scripts/msix-bridge.js` 自动补齐；两个架构的 ffmpeg sidecar 仓库均已附带，产物从 `src-tauri/target/msix/` 自动归档到 `releases/windows/`（仅单架构 `.msix`，`.msixbundle` 合并包留原处）
- MSIX 版通过 `store-build` 特性禁用应用内自更新（商店接管），版本号必须为纯数字四段正式版，Identity 与 Partner Center 配置绑定勿改
- macOS 构建流程：`sync-version` → `rustup target add <target>` → `tauri build --target <target> --config src-tauri/tauri.macos.conf.json` → 产物归档；ffmpeg sidecar 由 CI 构建时自动拉取，本地无需准备
- macOS 分发需签名与公证，未签名包首次打开右键绕过 Gatekeeper

---

## 📐 技术架构

弦予音乐采用 Tauri 2.x 驱动的前后端分离架构，前端 Vue 3 负责 UI 渲染与状态管理，Rust 后端负责音频引擎、数据库、文件扫描等高性能计算，两者通过 Tauri IPC（命令式 `invoke` + 事件式 `emit/listen`）进行跨进程通信。

```mermaid
flowchart TB
    subgraph FRONT[前端 · Vue 3 + TypeScript]
        main["src/main.ts<br/>创建 Vue 应用 · 安装 Pinia/Router<br/>按 getCurrentWindow().label 分发窗口"]
        router["src/router/ + views/<br/>11 条懒加载路由 · onboarding 守卫"]
        features["src/features/<br/>playback · library · settings · collections<br/>auth · pluginHost · download · onlineDetail<br/>desktopLyrics · miniPlayer · taskbarPlayer · tray · statistics · i18n · lyricsSettings · sleepTimer"]
        components["src/components/ · composables/<br/>layout / player / settings / overlays<br/>共享组件 · 组合式交互逻辑"]
        services["src/shared/stores/ + src/services/<br/>ui · navigation · audioExport<br/>pluginEngine / lxPluginEngine / tauri API / downloadService"]
    end

    subgraph IPC[Tauri 2.x IPC 边界]
        invoke["invoke() 命令式调用<br/>emit / listen 事件式同步"]
        windows["6 个独立窗口<br/>main · desktop-lyrics · mini-player<br/>taskbar-player · tray-menu · volume-popover"]
    end

    subgraph RUST[Rust 后端 · src-tauri/src]
        lib["lib.rs<br/>集中注册 #[tauri::command] · 状态与窗口管理"]
        player["player/ · player/sound_effect/ · player/plugin_host/<br/>8 层 Source 链 · WASAPI 独占/cpal 共享 · 30+ DSP<br/>VST3/CLAP 机架"]
        domain["music/ · database/ · remote/ · cloud/ · dlna/<br/>statistics/ · toolbox/ · security/ · control_channel/ · airplay/"]
        shared["xianyu_core（git submodule · core）<br/>共享纯逻辑：cloud parser · 规则/版本/推荐等"]
        guard["xy-net-guard / xy-plugin-host<br/>出站 SSRF 防护 · QuickJS 运行时（共享边界）"]
    end

    subgraph PLATFORM[平台层]
        win["Windows<br/>WASAPI 独占 · 系统媒体控制 SMTC · NSIS / MSIX"]
        mac["macOS / Linux<br/>coreaudio / ALSA-Pulse · 各平台打包"]
    end

    main --> router --> features --> components --> services
    services --> invoke --> lib
    services -.-> windows
    lib --> player
    lib --> domain
    domain --> shared --> guard
    player --> win
    player --> mac
    windows -.->|多窗口状态协议<br/>Ready/State/Action| invoke
```

**分层依赖约束：**

- **入口 `main.ts` / `router/` / `views/`** 只负责窗口分发、路由与组合页面；页面通过 `features/` 或共享 `services/` 获取能力，不直接拼装 Rust 模块逻辑。
- **`features/`** 按业务域自包含（Store + Composable + 辅助逻辑）；`playback`、`library` 是权威实现，`composables/player*.ts` 仅保留兼容再导出。跨功能状态放 `src/shared/stores/`，不要跨 feature 直接改对方内部状态。
- **`components/`** 只负责渲染与交互，数据与副作用经 props / composable / feature Store 注入。
- **`services/tauri/`** 是前端访问 Rust 的唯一 Tauri API 封装层；新增命令优先在此收口，不在组件里散落 `invoke`。
- **Rust 后端**：`src-tauri/src/lib.rs` 是命令注册与窗口/状态编排的唯一入口；`player/`、`music/`、`database/`、`remote/` 等域模块之间通过明确的状态/命令边界协作；共享纯逻辑应优先下沉 `xianyu_core` / `xy-plugin-host`，避免在 `plugin_host` 与 TS 引擎复制规则（后续收敛方向见 `XianYu-Music-Core/ARCHITECTURE.md`）。
- **平台层**只承载操作系统的音频输出、窗口/托盘与打包差异（WASAPI / coreaudio / ALSA-Pulse），不承载业务规则。

### 前端架构

采用 **Feature-based 模块化** 设计，每个功能领域自包含 Store + Composable + 辅助逻辑，而非按技术层分目录：

> 播放与音乐库领域的权威实现位于 `src/features/playback/`、`src/features/library/`。`src/composables/player*.ts` 仅保留少量旧路径兼容再导出，新增业务逻辑和测试应优先落在 `features/`，避免重构中间态继续扩散。

| 层级 | 说明 |
| --- | --- |
| **入口 `main.ts`** | 创建 Vue 应用，安装 Pinia + Router；通过 `getCurrentWindow().label` 分发到 6 个窗口的独立渲染逻辑；三重错误捕获 + 动态导入失败自动刷新恢复 |
| **路由 `router/`** | 11 条懒加载路由（首页 / 收藏 / 最近 / 歌手 / 专辑 / 插件 / 设置 / 认证 / 搜索 / 插件详情 / 引导），含 onboarding 路由守卫 |
| **功能模块 `features/`** | 13 个自包含模块：`playback`（播放+音效双 Store）、`library`（音乐库 songPool + intern pool 高性能设计）、`settings`（全局设置中心）、`collections`（收藏歌单）、`desktopLyrics` / `miniPlayer` / `taskbarPlayer` / `tray`（窗口纯逻辑模块）、`download` / `auth` / `onlineDetail` / `lyricsSettings` / `statistics` |
| **共享 Store `shared/stores/`** | 跨功能状态：`ui`（面板可见性）、`navigation`（导航/搜索历史）、`audioExport`（导出进度） |
| **组件 `components/`** | 按域划分：`layout`（Shell/侧边栏/底栏/标题栏）、`player`（播放详情/歌词/可视化/队列）、`settings`（15 个设置面板）、`overlays`（右键菜单/弹窗）、`home` / `song-list` / `statistics` |
| **服务层 `services/`** | `pluginEngine`（MusicFree 插件引擎，82KB）、`lxPluginEngine`（落雪插件引擎）、`tauri/`（API 封装）、`downloadService` |
| **构建优化** | Vite 手动分包：`vendor-vue` / `vendor-tauri` / `vendor-utils` 等按域拆分；WASM + TopLevelAwait 插件支持 |

### 后端架构

Rust 后端由多个业务模块组成，通过 `src-tauri/src/lib.rs` 集中注册 `#[tauri::command]`。命令数量随功能迭代变化较快，实际可调用清单以 `tauri::generate_handler![...]` 中的注册项和 `src-tauri/capabilities/*.json` 的权限分组为准。

| 模块 | 职责 | 关键技术 |
| --- | --- | --- |
| **`player/`** | 音频播放引擎 | 单音频线程 + mpsc 命令通道；8 层 Source 链（BufferedSource → VolumeNormalizer → Equalizer → SoundEffect → PluginHost → UserVolume → ClipGuard → TimedSource）；WASAPI 独占模式 + cpal 共享模式双后端；无锁可视化环形缓冲（AtomicU32）；vendored rodio 定制 100ms 缓冲 |
| **`player/sound_effect/`** | 30+ 种音效 DSP | 变调变速（OLA）、10 段 EQ（Biquad 级联）、Freeverb + 卷积混响、3D/8D/36D 环绕、压缩/限制/激励器/LoFi；Mutex + dirty flag 非阻塞音频线程同步 |
| **`player/plugin_host/`** | VST3 / CLAP 第三方插件机架 | truce-rack 宿主（VST3 + CLAP 双格式）；系统插件目录自动扫描；Rack 多槽位串联 + 参数持久化；Windows 原生编辑器窗口 |
| **`music/`** | 音乐库管理 | rayon 并行增量扫描（mtime/size diff）；lofty + symphonia 双引擎标签解析；CUE 整轨分割；封面双级缓存（150px + 800px，LRU 4GB） |
| **`database/`** | SQLite 数据持久化 | WAL 模式 + NORMAL 同步；14 张表（songs / artists / song_artists / play_history / song_stats / daily_stats / song_loudness / remote_sources ...）；增量迁移 |
| **`remote/`** | 远程音源 | WebDAV PROPFIND/GET（quick-xml）；流式缓存（SHA256 命名，LRU 5GB）；播放 50% 预缓存整曲 |
| **`toolbox/`** | 工具箱 | reqwest 流式下载（进度事件）；音频元数据嵌入；更新检查；文件重命名（tags/rules/auto）；听歌识曲（内置 MD5 + 酷狗指纹接口） |

### IPC 通信与插件系统

**双通道 IPC**：命令式 `invoke()`（180+ 个自定义命令，覆盖播放/库/统计/窗口/插件/下载全场景）+ 事件式 `emit/listen`（多窗口实时状态同步，含 Ready 握手 → State 推送 → State Applied 确认 → Action 回传完整协议）。

**双格式插件引擎**：同时兼容 MusicFree 与 LX 落雪两种插件格式，所有插件 HTTP 请求通过 Rust 后端 `plugin_http_request` 代理（绕过 WebView CORS），自动处理 Cookie 注入、图片代理（Referer 伪装）、插件云端同步。

### 多窗口架构

6 个窗口共享同一前端应用，通过 `window.label` 路由到不同组件：

| 窗口 | 用途 | 特性 |
| --- | --- | --- |
| `main` | 主窗口完整界面 | 无边框透明，1200×800 |
| `desktop-lyrics` | 桌面歌词悬浮窗 | 置顶 + 穿透 + 自定义样式 |
| `mini-player` | 迷你播放器 | 置顶 + 启动预热 |
| `taskbar-player` | 任务栏播放控制条 | Win32 `WS_EX_NOACTIVATE` 不抢焦点 + Z 序守护 |
| `tray-menu` | 系统托盘菜单 | 智能定位 + 子菜单展开方向检测 |
| `volume-popover` | 迷你播放器音量浮窗 | 独立浮窗 + 与迷你播放器联动 |

### 技术栈

| 层级 | 技术 |
| --- | --- |
| **前端** | Vue 3.5 (Composition API)、Vite 6、TypeScript 5.6、Tailwind CSS 4.0、Pinia 3、Vue Router 4、自研逐字歌词引擎、PixiJS（流光背景）、TanStack Virtual（虚拟列表） |
| **后端** | Rust (edition 2021)、Tauri 2.x、rodio 0.20（vendored 定制）、cpal 0.15、symphonia 0.5、lofty 0.21、rusqlite 0.38（bundled SQLite）、souvlaki 0.7（SMTC 系统媒体控制）、rustfft 6.4、reqwest 0.12、wasapi 0.23（独占模式） |
| **数据库** | SQLite（WAL 模式，14 张表，增量迁移） |
| **构建工具** | Vite 6 + WASM 插件、vitest（前端测试）、cargo test（Rust 测试）、NSIS（Windows 安装包） |

---

## ⚖️ 许可与资产声明 

- **源码可见协议**：本项目基于 **弦予源码可见协议（XianYu Source-Available License，XSAL）1.2** 授权发布：允许个人非商业自编译、修改及累计不超过 500 人的小范围非商业分发，禁止任何商业使用；完整协议内容请参阅 [LICENSE](LICENSE)。
- **资产版权**：本项目内包含的所有视觉资产（包括但不限于应用 Logo、插图、截图等）均属弦予音乐开发组所有。未经开发组明确授权，请勿将这些图片资产用于任何商业用途或二次分发。

---

*更新日期：2026-09-30*

## 官方构建渠道

- 本地 `pnpm run tauri build` 默认为社区构建（`community`，不内置官方服务器地址与密钥）。
- 官方发布走 `.github/workflows/release.yml`，自动注入 `XY_BUILD_CHANNEL=official`、`XY_OFFICIAL_API_SECRET`（需在仓库 Secrets 配置）与 `XY_BUILD_COMMIT`。
