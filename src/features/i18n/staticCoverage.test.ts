import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
    NodeTypes,
    parse as parseTemplate,
    type RootNode,
    type TemplateChildNode,
} from "@vue/compiler-dom";
import { parse as parseSfc } from "@vue/compiler-sfc";
import * as ts from "typescript";

import { toEnglish } from "./english";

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
        if ("children" in node) node.children.forEach(visit);
        if (node.type === NodeTypes.IF) {
            node.branches.forEach((branch) => branch.children.forEach(visit));
        }
        if (node.type === NodeTypes.FOR) node.children.forEach(visit);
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

/**
 * 枚举表达式在运行时可能出现的静态文案样本：
 * - 字符串字面量 / 模板字符串（插值按 Sample / 1 或三元分支里的中文字面量代入）
 * - 三元表达式、`||` / `??` 兜底、字符串拼接
 * 非静态变量返回空数组，由外层模板用占位符代替。
 */
function expressionSamples(
    expression: ts.Expression,
    constants: Map<string, string[]> = new Map(),
): string[] {
    const node = unwrapExpression(expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return [node.text];
    }
    if (ts.isIdentifier(node)) {
        return constants.get(node.text) ?? [];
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
            const innerSamples = expressionSamples(part.expression, constants);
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
            return expressionSamples(node.whenTrue, constants);
        }
        const whenTrue = expressionSamples(node.whenTrue, constants);
        const whenFalse = expressionSamples(node.whenFalse, constants);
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
            const left = expressionSamples(node.left, constants);
            const right = expressionSamples(node.right, constants);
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
            const left = expressionSamples(node.left, constants);
            const right = expressionSamples(node.right, constants);
            if (left.length > 0 && right.length > 0) {
                return combineSamples(left, right);
            }
            return [];
        }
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
    // 让后续 toast 模板能代入真实文案而不是 `1`。
    const constants = new Map<string, string[]>();
    const collectConstants = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer &&
            !constants.has(node.name.text)
        ) {
            const samples = expressionSamples(node.initializer);
            if (samples.some((sample) => hasHan(sample))) {
                constants.set(node.name.text, samples);
            }
        }
        ts.forEachChild(node, collectConstants);
    };
    collectConstants(sourceFile);

    const samples: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && isToastCall(node) && node.arguments.length > 0) {
            for (const sample of expressionSamples(node.arguments[0], constants)) {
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
