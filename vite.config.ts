import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";
import { fileURLToPath, URL } from "node:url";

const host = process.env.TAURI_DEV_HOST;

const preserveRuntimeThemeAlpha = (): Plugin => ({
    name: "xianyu-preserve-runtime-theme-alpha",
    enforce: "post" as const,
    generateBundle(_options, bundle) {
        Object.values(bundle).forEach((asset) => {
            if (
                asset.type !== "asset" ||
                !asset.fileName.endsWith(".css") ||
                typeof asset.source !== "string"
            ) {
                return;
            }

            asset.source = asset.source.replace(
                /:#ec4141([0-9a-f]{2})(?=!important|[;}])/gi,
                (_match, alphaHex) =>
                    `:rgb(var(--theme-color-rgb) / ${(Number.parseInt(alphaHex, 16) / 255).toFixed(4)})`,
            );
        });
    },
});

export default defineConfig({
    plugins: [vue(), wasm(), topLevelAwait(), preserveRuntimeThemeAlpha()],
    resolve: {
        alias: {
            path: fileURLToPath(
                new URL("./src/shims/pathBrowser.ts", import.meta.url),
            ),
        },
    },
    // Web Worker 配置：插件沙箱使用 ES 模块格式的 Worker
    worker: {
        format: "es",
    },
    build: {
        target: "esnext",
        // 显式声明压缩器：vite-plugin-top-level-await 会在 config 钩子里读取该值，
        // 未显式配置时插件可能读不到 Vite 默认值而按未压缩方式输出业务 chunk。
        minify: "esbuild",
        // sourcemap 仅用于排查 parentNode 等线上崩溃时按需开启：
        // XIANYU_SOURCEMAP=1 npm run build
        sourcemap: process.env.XIANYU_SOURCEMAP === "1" ? ("hidden" as const) : false,
        // 桌面端 Tauri 包本地加载资源；语言包/二维码等大依赖已按功能拆为按需 chunk，
        // 其余业务与三方 chunk 单文件控制在约 1.3 MB 内。
        chunkSizeWarningLimit: 1300,
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes("node_modules")) {
                        return;
                    }
                    if (id.includes("/@tauri-apps/")) {
                        return "vendor-tauri";
                    }
                    // Vue 框架：主包是薄壳（re-export 存根），真正运行时在 /@vue/* 子包。
                    // 二者必须同 chunk，避免 schema/运行时出现两份实例导致 vnode/DOM 元数据错位。
                    // （parentNode 崩溃的根因不在分包，而在 MainShell 启动重绘时的
                    //   transition 分支切换整树重挂载——见 MainShell.vue router-view。）
                    if (
                        id.includes("/@vue/") ||
                        id.includes("/vue/") ||
                        id.includes("/vue-router/") ||
                        id.includes("/pinia/")
                    ) {
                        return "vendor-vue";
                    }
                    if (
                        id.includes("/cheerio/") ||
                        id.includes("/htmlparser2/") ||
                        id.includes("/domhandler/") ||
                        id.includes("/domutils/") ||
                        id.includes("/css-select/") ||
                        id.includes("/parse5/") ||
                        id.includes("/entities/")
                    ) {
                        return "vendor-html";
                    }
                    if (
                        id.includes("/crypto-js/") ||
                        id.includes("/blueimp-md5/") ||
                        id.includes("/big-integer/") ||
                        id.includes("/buffer/")
                    ) {
                        return "vendor-crypto";
                    }
                    if (
                        id.includes("/dayjs/") ||
                        id.includes("/he/") ||
                        id.includes("/pinyin-pro/")
                    ) {
                        return "vendor-utils";
                    }
                    // 大体积/按功能使用的三方库独立分包，避免整包进入首屏 vendor-misc：
                    // opencc 仅繁简转换使用；qrcode 仅登录/引导页使用；虚拟滚动仅列表页使用。
                    if (id.includes("/opencc-js/")) {
                        return "vendor-opencc";
                    }
                    if (
                        id.includes("/qrcode/") ||
                        id.includes("/dijkstrajs/")
                    ) {
                        return "vendor-qrcode";
                    }
                    if (id.includes("/@tanstack/")) {
                        return "vendor-virtual";
                    }
                    if (id.includes("/lucide-vue-next/")) {
                        return "vendor-icons";
                    }
                    if (
                        id.includes("/axios/") ||
                        id.includes("/follow-redirects/") ||
                        id.includes("/proxy-from-env/") ||
                        id.includes("/https-proxy-agent/") ||
                        id.includes("/form-data/") ||
                        id.includes("/asynckit/") ||
                        id.includes("/combined-stream/") ||
                        id.includes("/delayed-stream/") ||
                        id.includes("/mime-types/") ||
                        id.includes("/qs/") ||
                        id.includes("/side-channel/") ||
                        id.includes("/object-inspect/") ||
                        id.includes("/get-intrinsic/") ||
                        id.includes("/call-bind") ||
                        id.includes("/dunder-proto/") ||
                        id.includes("/es-errors/") ||
                        id.includes("/es-define-property/") ||
                        id.includes("/es-object-atoms/") ||
                        id.includes("/function-bind/") ||
                        id.includes("/gopd/") ||
                        id.includes("/has-symbols/") ||
                        id.includes("/hasown/") ||
                        id.includes("/math-intrinsics/")
                    ) {
                        return "vendor-http";
                    }
                    // 其余零散三方库统一收入 vendor-misc，避免 node_modules 撑大入口 chunk。
                    // 与已独立分包库存在直接互相依赖的包不要单独再拆，避免形成循环 chunk。
                    return "vendor-misc";
                },
            },
        },
    },

    // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
    //
    // 1. prevent Vite from obscuring rust errors
    clearScreen: false,
    // 2. tauri expects a fixed port, fail if that port is not available
    server: {
        port: 1420,
        strictPort: true,
        host: host || false,
        hmr: host
            ? {
                  protocol: "ws",
                  host,
                  port: 1421,
              }
            : undefined,
        watch: {
            // 3. tell Vite to ignore watching `src-tauri`
            ignored: ["**/src-tauri/**"],
        },
    },
});
