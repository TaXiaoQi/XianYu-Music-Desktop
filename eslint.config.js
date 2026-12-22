import js from "@eslint/js";
import vue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";

const FEATURE_NAMES = ["auth","collections","desktopLyrics","download","library","lyricsSettings","miniPlayer","onlineDetail","playback","pluginHost","settings","sleepTimer","statistics","taskbarPlayer","tray"];

export default tseslint.config(
    {
        ignores: [
            "dist/**",
            "node_modules/**",
            "src-tauri/**",
            "truce-rack-feasibility/**",
            "public/**",
            "scripts/ffmpeg/toolchain/**",
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    ...vue.configs["flat/essential"],
    {
        files: ["**/*.{js,mjs,cjs,ts,vue}"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: {
                ...globals.browser,
                ...globals.node,
            },
            parserOptions: {
                parser: tseslint.parser,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            "no-console": "off",
            "no-empty": ["error", { allowEmptyCatch: true }],
            "no-useless-assignment": "off",
            "@typescript-eslint/no-empty-object-type": "off",
            "@typescript-eslint/no-unused-expressions": "off",
            "vue/multi-word-component-names": "off",
            "vue/no-mutating-props": "off",
        },
    },
    {
        files: ["src/**/*.{ts,vue}"],
        rules: {
            "@typescript-eslint/no-explicit-any": "error",
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrors: "none",
                },
            ],
            "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
            // 表单/皮肤草稿等响应式对象按既有架构由子组件原地更新；
            // 仅限制直接改写 prop 本身，避免静默丢弃 v-model 更新。
            "vue/no-mutating-props": ["error", { shallowOnly: true }],
        },
    },
    {
        // 历史测试中存在大量 mock 的 any 断言，后续单独治理；生产源码零 any 由上方规则守护。
        files: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-explicit-any": "off",
        },
    },
    {
        files: ["src/**/*.{ts,vue}"],
        rules: {
            "no-restricted-syntax": [
                "error",
                {
                    selector:
                        "ImportDeclaration[source.value='@tauri-apps/api/core'] > ImportSpecifier[imported.name='invoke']",
                    message:
                        "Use tauriInvoke from services/tauri/invoke instead of raw invoke from @tauri-apps/api/core.",
                },
            ],
        },
    },
    {
        // invoke.ts 封装层和 pluginApi.ts mock 占位需要原始 invoke
        files: [
            "src/services/tauri/invoke.ts",
            "src/services/tauri/pluginApi.ts",
        ],
        rules: {
            "no-restricted-syntax": "off",
        },
    },
    {
        files: ["**/*.{ts,vue}"],
        rules: {
            "no-undef": "off",
        },
    },
    // ==================== 分层依赖边界（见 docs/architecture-layers.md） ====================
    // 依赖方向：types/utils(叶子) → services/tauri|storage|auth|domain → features → composables → components/views；
    // router 仅由 app 装配层（router/index.ts、main.ts）引用，业务层走 services/domain/navigationBridge。
    // 跨层 type-only import 不产生运行时耦合，统一允许（allowTypeImports: true）。
    {
        files: ["src/services/**/*.{ts,vue}"],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "**/features/**",
                                "**/components/**",
                                "**/views/**",
                                "**/composables/**",
                                "**/shared/**",
                                "**/router/**",
                                "**/router",
                            ],
                            allowTypeImports: true,
                            message:
                                "分层约束：services 层不得反向依赖 features/components/views/composables/shared/router（type-only 允许）。请使用依赖倒置端口（playbackSnapshot、navigationBridge 等）或把编排逻辑上移到上层。",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/utils/**/*.{ts,vue}"],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "**/services/**",
                                "**/features/**",
                                "**/components/**",
                                "**/views/**",
                                "**/composables/**",
                                "**/shared/**",
                                "**/router/**",
                                "**/caches/**",
                            ],
                            allowTypeImports: true,
                            message:
                                "分层约束：utils 必须是纯叶子层，不得依赖 services/features/components/views/composables/router/caches（仅 type-only 例外）。需要平台能力的工具请上移到 services/domain，或通过端口注入实现。",
                        },
                    ],
                },
            ],
        },
    },
    // stores 状态层（Pinia）不得反向依赖 features/composables/组件等
    {
        files: ["src/stores/**/*.{ts,vue}"],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": ["error", {
                patterns: [{
                    group: ["**/features/**","**/components/**","**/views/**","**/composables/**","**/shared/**","**/router/**","**/i18n/**"],
                    allowTypeImports: true,
                    message: "分层约束：stores 状态层不得依赖 features/components/views/composables/i18n/router（type-only 允许）。需要对话框等上层能力请走 services/domain 端口（如 authPromptPort）。",
                }],
            }],
        },
    },
    // i18n 国际化基础设施层：仅依赖 types/utils/services/stores
    {
        files: ["src/i18n/**/*.{ts,vue}"],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": ["error", {
                patterns: [{
                    group: ["**/features/**","**/components/**","**/views/**","**/composables/**","**/shared/**","**/router/**"],
                    allowTypeImports: true,
                    message: "分层约束：i18n 基础设施层不得依赖 features/components/views/composables/shared/router（type-only 允许）。",
                }],
            }],
        },
    },
    // features 同层隔离：运行时禁止交叉 import 其他 feature（type-only 允许），禁止依赖组件/视图/router
    ...FEATURE_NAMES.map((feature) => ({
        files: [`src/features/${feature}/**/*.{ts,vue}`],
        ignores: ["src/**/*.test.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": ["error", {
                patterns: [
                    {
                        group: FEATURE_NAMES.filter((other) => other !== feature).flatMap((other) => [
                            `**/features/${other}/**`,
                            `../${other}/**`,
                            `../../${other}/**`,
                            `../../../${other}/**`,
                        ]),
                        allowTypeImports: true,
                        message: `分层约束：features/${feature} 不得在运行时依赖其他 feature（type-only 允许）。跨 feature 协作请下沉到 services/domain、stores 共享状态层，或上移到 composables 编排层。`,
                    },
                    {
                        group: ["**/components/**","**/views/**","**/router/**","**/router"],
                        allowTypeImports: true,
                        message: "分层约束：features 层不得依赖 components/views/router（type-only 允许）。路由跳转请使用 services/domain/navigationBridge；预加载 UI 组件请在组件/composable/装配层完成。",
                    },
                ],
            }],
        },
    })),
);
