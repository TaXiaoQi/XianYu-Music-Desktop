import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
    NodeTypes,
    parse as parseTemplate,
    type RootNode,
    type TemplateChildNode,
} from "@vue/compiler-dom";
import { parse as parseSfc } from "@vue/compiler-sfc";
import * as ts from "typescript";

import { preloadEnglishTranslations, toEnglish } from "./english";

beforeAll(async () => {
    await preloadEnglishTranslations();
});

const hasHan = (value: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(value);
const roots = ["components", "views"].map((directory) =>
    resolve(process.cwd(), "src", directory),
);
const scriptRoot = resolve(process.cwd(), "src");
const ignoredSamples = new Set([
    "第一次参观卢浮宫",
    "我要离开家去往海岸线",
    "知难辞",
    "@知难辞",
    "どうせ私なんかと",
    "反正像我这样的人",
    "夜航星",
]);

// 脚本里会直接展示给用户的提示调用。模板静态文案由下面的 AST 测试覆盖，
// 但 <script> 里的 toast / 进度提示 / 右键菜单 flash 提示只有运行时才渲染，
// 必须单独扫描并强制存在英文翻译。
const TOAST_CALLEES = new Set([
    "showToast",
    "showProgressToast",
    "openDoneDialog",
    "showMessage",
    "flash",
    // MasterPanel、useHomeBatchActions 等用本地 notify(text, kind) 出口包装 toast。
    "notify",
]);
const TOAST_HANDLE_METHODS = new Set(["update", "complete", "fail"]);
const TOAST_HANDLE_RECEIVER_RE = /(progress|toast)/i;

function collectVueFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return collectVueFiles(path);
        return entry.isFile() && entry.name.endsWith(".vue") ? [path] : [];
    });
}

function collectScriptFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return collectScriptFiles(path);
        if (!entry.isFile() || !/\.(vue|ts)$/.test(entry.name)) return [];
        if (/\.(test|spec)\.ts$/.test(entry.name) || entry.name.endsWith(".d.ts")) {
            return [];
        }
        return [path];
    });
}

function collectStaticText(root: RootNode): string[] {
    const values: string[] = [];
    const visit = (node: RootNode | TemplateChildNode) => {
        if (node.type === NodeTypes.TEXT) {
            const normalized = node.content.trim().replace(/\s+/g, " ");
            if (hasHan(normalized)) values.push(normalized);
            return;
        }
        if (node.type === NodeTypes.ELEMENT) {
            for (const prop of node.props) {
                if (
                    prop.type === NodeTypes.ATTRIBUTE &&
                    ["title", "placeholder", "aria-label"].includes(
                        prop.name,
                    ) &&
                    prop.value &&
                    hasHan(prop.value.content)
                ) {
                    values.push(prop.value.content.trim().replace(/\s+/g, " "));
                }
            }
        }
        const visitChild = (child: unknown) => visit(child as RootNode | TemplateChildNode);
        if ("children" in node) node.children.forEach(visitChild);
        if (node.type === NodeTypes.IF) {
            node.branches.forEach((branch) => branch.children.forEach(visitChild));
        }
        if (node.type === NodeTypes.FOR) node.children.forEach(visitChild);
    };
    visit(root);
    return values;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
    let current = expression;
    while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isNonNullExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

function combineSamples(left: string[], right: string[]): string[] {
    const values: string[] = [];
    for (const a of left) {
        for (const b of right) {
            values.push(a + b);
        }
    }
    return [...new Set(values)];
}

interface SampleContext {
    constants: Map<string, string[]>;
    arrays: Map<string, ts.Expression[]>;
    pushes: Map<string, ts.Expression[]>;
}

function createSampleContext(): SampleContext {
    return {
        constants: new Map(),
        arrays: new Map(),
        pushes: new Map(),
    };
}

/** 把若干元素样本按分隔符连接（笛卡尔积）。 */
function joinSampleLists(lists: string[][], separator: string): string[] {
    if (lists.length === 0) return [];
    let samples = lists[0];
    for (let index = 1; index < lists.length; index++) {
        const next: string[] = [];
        for (const prefix of samples) {
            for (const item of lists[index]) {
                next.push(prefix + separator + item);
            }
        }
        samples = next;
    }
    return [...new Set(samples)];
}

/**
 * 展开 `parts.join('，')` 的运行时组合。声明里的元素始终参与，后续
 * `parts.push(...)` 是条件追加，枚举这些可选元素的子集即可覆盖真实组合，
 * 同时避免生成“只有可选项、没有必选项”这种不可能出现的样本。
 */
function joinCallSamples(node: ts.CallExpression, ctx: SampleContext): string[] {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "join") {
        return [];
    }
    const separator =
        node.arguments.length > 0
            ? expressionSamples(node.arguments[0], ctx)[0] ?? ","
            : ",";
    const receiver = callee.expression;
    let mandatory: ts.Expression[] = [];
    let optional: ts.Expression[] = [];
    if (ts.isArrayLiteralExpression(receiver)) {
        mandatory = receiver.elements.filter(
            (element): element is ts.Expression => !ts.isSpreadElement(element),
        );
    } else if (ts.isIdentifier(receiver)) {
        mandatory = ctx.arrays.get(receiver.text) ?? [];
        optional = ctx.pushes.get(receiver.text) ?? [];
    }
    if (mandatory.length === 0 && optional.length === 0) return [];

    // 可选项过多时只验证全量拼接，避免组合爆炸。
    const masks =
        optional.length > 8
            ? [(1 << optional.length) - 1]
            : Array.from({ length: 1 << optional.length }, (_, index) => index);
    const samples: string[] = [];
    for (const mask of masks) {
        const chosen = [
            ...mandatory,
            ...optional.filter((_, index) => (mask & (1 << index)) !== 0),
        ];
        if (chosen.length === 0) continue;
        const lists = chosen.map((element) => {
            const inner = expressionSamples(element, ctx);
            return inner.length > 0 ? inner : ["1"];
        });
        samples.push(...joinSampleLists(lists, separator));
    }
    return [...new Set(samples)];
}

/**
 * 枚举表达式在运行时可能出现的静态文案样本：
 * - 字符串字面量 / 模板字符串（插值按 Sample / 1 或三元分支里的中文字面量代入）
 * - 三元表达式、`||` / `??` 兜底、字符串拼接、数组 `join`
 * 非静态变量返回空数组，由外层模板用占位符代替。
 */
function expressionSamples(
    expression: ts.Expression,
    ctx: SampleContext = createSampleContext(),
): string[] {
    const node = unwrapExpression(expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return [node.text];
    }
    if (ts.isIdentifier(node)) {
        return ctx.constants.get(node.text) ?? [];
    }
    if (ts.isTemplateExpression(node)) {
        const parts: Array<{ text: string } | { expression: ts.Expression }> = [
            { text: node.head.text },
        ];
        for (const span of node.templateSpans) {
            parts.push({ expression: span.expression });
            parts.push({ text: span.literal.text });
        }
        let samples = [""];
        for (const part of parts) {
            if ("text" in part) {
                samples = samples.map((sample) => sample + part.text);
                continue;
            }
            const innerSamples = expressionSamples(part.expression, ctx);
            const placeholder = innerSamples.length > 0 ? innerSamples : ["1"];
            const next: string[] = [];
            for (const sample of samples) {
                for (const option of placeholder) {
                    next.push(sample + option);
                }
            }
            samples = [...new Set(next)];
        }
        return samples;
    }
    if (ts.isConditionalExpression(node)) {
        // 代码里显式按 isEnglish 分支时，英文界面只会走 true 分支（且已是英文）。
        if (/\bisEnglish\b/.test(node.condition.getText())) {
            return expressionSamples(node.whenTrue, ctx);
        }
        const whenTrue = expressionSamples(node.whenTrue, ctx);
        const whenFalse = expressionSamples(node.whenFalse, ctx);
        const values = [...whenTrue, ...whenFalse];
        // 只要有一个分支是动态值，就补一个占位符验证静态外壳。
        if (whenTrue.length === 0 || whenFalse.length === 0) values.push("1");
        return [...new Set(values)];
    }
    if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (
            operator === ts.SyntaxKind.BarBarToken ||
            operator === ts.SyntaxKind.QuestionQuestionToken
        ) {
            const left = expressionSamples(node.left, ctx);
            const right = expressionSamples(node.right, ctx);
            if (left.length > 0 && right.length > 0) {
                return [...new Set([...left, ...right])];
            }
            // 一侧是动态值时用占位符验证静态外壳，另一侧的中文兜底值单独验证。
            const staticSide = left.length > 0 ? left : right;
            if (staticSide.length > 0) {
                return [...new Set([...staticSide, "1"])];
            }
            return [];
        }
        if (operator === ts.SyntaxKind.PlusToken) {
            const left = expressionSamples(node.left, ctx);
            const right = expressionSamples(node.right, ctx);
            if (left.length > 0 && right.length > 0) {
                return combineSamples(left, right);
            }
            return [];
        }
    }
    if (ts.isCallExpression(node)) {
        return joinCallSamples(node, ctx);
    }
    return [];
}

function isToastCall(node: ts.CallExpression): boolean {
    const callee = node.expression;
    if (ts.isIdentifier(callee)) {
        return TOAST_CALLEES.has(callee.text);
    }
    if (ts.isPropertyAccessExpression(callee)) {
        if (TOAST_CALLEES.has(callee.name.text)) return true;
        if (
            TOAST_HANDLE_METHODS.has(callee.name.text) &&
            ts.isIdentifier(callee.expression) &&
            TOAST_HANDLE_RECEIVER_RE.test(callee.expression.text)
        ) {
            return true;
        }
    }
    return false;
}

function collectScriptToastSamples(source: string, fileName: string): string[] {
    const sourceFile = ts.createSourceFile(
        fileName,
        source,
        ts.ScriptTarget.Latest,
        true,
        fileName.endsWith(".vue") ? ts.ScriptKind.TS : ts.ScriptKind.TSX,
    );
    // 预扫描简单的字符串常量（如 `const action = enabled ? '启用' : '关闭'`），
    // 让后续 toast 模板能代入真实文案而不是 `1`；同时记录数组声明与 push，
    // 使 `parts.join('，')` 能展开为条件组合文案。
    const ctx = createSampleContext();
    const collectContext = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer
        ) {
            if (ts.isArrayLiteralExpression(node.initializer)) {
                if (!ctx.arrays.has(node.name.text)) {
                    ctx.arrays.set(
                        node.name.text,
                        node.initializer.elements.filter(
                            (element): element is ts.Expression =>
                                !ts.isSpreadElement(element),
                        ),
                    );
                }
            } else if (!ctx.constants.has(node.name.text)) {
                const samples = expressionSamples(node.initializer, ctx);
                if (samples.some((sample) => hasHan(sample))) {
                    ctx.constants.set(node.name.text, samples);
                }
            }
        }
        if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "push" &&
            ts.isIdentifier(node.expression.expression) &&
            node.arguments.length > 0
        ) {
            const name = node.expression.expression.text;
            const list = ctx.pushes.get(name) ?? [];
            list.push(node.arguments[0]);
            ctx.pushes.set(name, list);
        }
        ts.forEachChild(node, collectContext);
    };
    collectContext(sourceFile);

    const samples: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && isToastCall(node) && node.arguments.length > 0) {
            for (const sample of expressionSamples(node.arguments[0], ctx)) {
                if (hasHan(sample)) samples.push(sample);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return samples;
}

describe("English static interface coverage", () => {
    it("has translations for static Chinese interface text", () => {
        const missing = new Set<string>();
        for (const file of roots.flatMap(collectVueFiles)) {
            const source = readFileSync(file, "utf8");
            const { descriptor } = parseSfc(source, { filename: file });
            if (!descriptor.template) continue;
            const template = parseTemplate(descriptor.template.content);
            for (const text of collectStaticText(template)) {
                if (!ignoredSamples.has(text) && toEnglish(text) === text)
                    missing.add(text);
            }
        }

        expect([...missing].sort()).toEqual([]);
    });

    it("has translations for Chinese text shown by script toast and hint calls", () => {
        const missing = new Set<string>();
        const seen = new Set<string>();
        for (const file of collectScriptFiles(scriptRoot)) {
            const source = readFileSync(file, "utf8");
            const rel = relative(scriptRoot, file).replace(/\\/g, "/");
            const scripts: string[] = [];
            if (file.endsWith(".vue")) {
                const { descriptor } = parseSfc(source, { filename: file });
                if (descriptor.script?.content) scripts.push(descriptor.script.content);
                if (descriptor.scriptSetup?.content) {
                    scripts.push(descriptor.scriptSetup.content);
                }
            } else {
                scripts.push(source);
            }
            for (const script of scripts) {
                for (const sample of collectScriptToastSamples(script, file)) {
                    const translated = toEnglish(sample);
                    if (!hasHan(translated)) continue;
                    const key = `${rel} | ${sample}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        missing.add(`${key} => ${translated}`);
                    }
                }
            }
        }

        expect([...missing].sort()).toEqual([]);
    });
});
