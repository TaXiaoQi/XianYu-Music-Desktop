import { getCurrentScope, onScopeDispose, watch } from 'vue';

import { useI18n } from './index';
import { englishTranslationsReady, preloadEnglishTranslations, toEnglish } from './english';
import { preloadTraditionalConverters, toTraditional, traditionalConverterReady } from './traditional';
import type { AppLanguage } from '../../types';
import { warnBoundaryIssue } from '../../utils/boundaryDiagnostics';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'CODE',
  'PRE',
  'TEXTAREA',
  'INPUT',
]);

const TRANSLATED_ATTRIBUTES = ['title', 'placeholder', 'aria-label'] as const;
const originalText = new WeakMap<Text, string>();
const appliedText = new WeakMap<Text, string>();
const originalAttributes = new WeakMap<Element, Map<string, string>>();
const appliedAttributes = new WeakMap<Element, Map<string, string>>();

const hasHan = (value: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(value);

function shouldSkipElement(element: Element): boolean {
  if (SKIP_TAGS.has(element.tagName)) return true;
  if (element.hasAttribute('data-no-translate')) return true;
  if ((element as HTMLElement).isContentEditable) return true;
  return false;
}

function isInsideSkippedSubtree(node: Node): boolean {
  let current: Node | null = node.parentNode;
  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE && shouldSkipElement(current as Element)) {
      return true;
    }
    current = current.parentNode;
  }
  return false;
}

function translateSource(source: string, language: AppLanguage): string {
  if (language === 'zh-TW') return toTraditional(source);
  if (language === 'en-US') return toEnglish(source);
  // zh-CN 是源码基准语言，文本本身已是大陆简体，原样返回即可。
  // 这里不能再过 toSimplified()：它走的是 OpenCC「台湾用语 → 大陆用语」反查表，
  // 做的是词汇替换而非单纯字形转换，会把已经正确的简体词改坏——
  // 实测 toSimplified('文件夹') === '文档夹'（台湾的「文件」= 大陆的「文档」）。
  // 该问题曾导致侧边栏「文件夹」在简中界面显示为「文档夹」。
  return source;
}

function translateTextNode(
  node: Text,
  language: AppLanguage,
  force = false,
  skipChecked = false,
): void {
  const current = node.nodeValue ?? '';
  if (!current.trim() || (!skipChecked && isInsideSkippedSubtree(node))) return;

  const previouslyApplied = appliedText.get(node);
  if (!force && previouslyApplied === current) return;

  if (!force) {
    if (hasHan(current)) {
      originalText.set(node, current);
    } else {
      originalText.delete(node);
      appliedText.delete(node);
      return;
    }
  }

  let source = originalText.get(node);
  if (!source) {
    // 基准语言下未运行观察器时新增的节点没有 original 记录，全量重译时以当前中文补登记
    if (!hasHan(current)) return;
    originalText.set(node, current);
    source = current;
  }
  const translated = translateSource(source, language);
  if (translated === current) {
    appliedText.delete(node);
    return;
  }

  appliedText.set(node, translated);
  node.nodeValue = translated;
}

function translateElementAttributes(
  element: Element,
  language: AppLanguage,
  force = false,
): void {
  if (element.hasAttribute('data-no-translate')) return;

  let originals = originalAttributes.get(element);
  let applied = appliedAttributes.get(element);
  if (!originals) {
    originals = new Map<string, string>();
    originalAttributes.set(element, originals);
  }
  if (!applied) {
    applied = new Map<string, string>();
    appliedAttributes.set(element, applied);
  }

  for (const attribute of TRANSLATED_ATTRIBUTES) {
    const current = element.getAttribute(attribute);
    if (!current) continue;
    if (!force && applied.get(attribute) === current) continue;

    if (!force) {
      if (hasHan(current)) {
        originals.set(attribute, current);
      } else {
        originals.delete(attribute);
        applied.delete(attribute);
        continue;
      }
    }

    let source = originals.get(attribute);
    if (!source) {
      if (!hasHan(current)) continue;
      originals.set(attribute, current);
      source = current;
    }
    const translated = translateSource(source, language);
    if (translated === current) {
      applied.delete(attribute);
      continue;
    }

    applied.set(attribute, translated);
    element.setAttribute(attribute, translated);
  }
}

function translateSubtree(root: Node, language: AppLanguage, force = false): void {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text, language, force);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE) {
    const rootElement = root as Element;
    translateElementAttributes(rootElement, language, force);
    if (shouldSkipElement(rootElement)) return;

    rootElement
      .querySelectorAll('[title], [placeholder], [aria-label]')
      .forEach(element => translateElementAttributes(element, language, force));
  }

  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const value = node.nodeValue;
        if (!value?.trim() || isInsideSkippedSubtree(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  let current = walker.nextNode();
  while (current) {
    translateTextNode(current as Text, language, force, true);
    current = walker.nextNode();
  }
}

export function useGlobalInterfaceLanguage(): void {
  const { language } = useI18n();
  let observer: MutationObserver | null = null;
  let rafId: number | null = null;
  let pendingMutations: MutationRecord[] = [];
  let activeLanguage: AppLanguage = 'zh-CN';
  let hasScannedDocument = false;

  const flushMutations = () => {
    rafId = null;
    const mutations = pendingMutations;
    pendingMutations = [];
    if (!observer || activeLanguage === 'zh-CN') return;

    const seenTextNodes = new Set<Text>();
    const seenElements = new Set<Element>();
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') {
        const textNode = mutation.target as Text;
        if (seenTextNodes.has(textNode)) continue;
        seenTextNodes.add(textNode);
        translateTextNode(textNode, activeLanguage);
        continue;
      }
      if (mutation.type === 'attributes') {
        const element = mutation.target as Element;
        if (seenElements.has(element)) continue;
        seenElements.add(element);
        translateElementAttributes(element, activeLanguage);
        continue;
      }
      for (const added of mutation.addedNodes) {
        if (added.nodeType === Node.TEXT_NODE) {
          const textNode = added as Text;
          if (seenTextNodes.has(textNode)) continue;
          seenTextNodes.add(textNode);
          translateTextNode(textNode, activeLanguage);
        } else {
          translateSubtree(added, activeLanguage);
        }
      }
    }
  };

  const scheduleFlush = () => {
    if (rafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      flushMutations();
      return;
    }
    rafId = requestAnimationFrame(flushMutations);
  };

  const cancelScheduledFlush = () => {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingMutations = [];
  };

  const stopObserver = () => {
    observer?.disconnect();
    observer = null;
    cancelScheduledFlush();
  };

  const startObserver = (nextLanguage: AppLanguage) => {
    stopObserver();
    activeLanguage = nextLanguage;
    if (typeof document === 'undefined' || !document.body) return;
    translateSubtree(document.body, activeLanguage, hasScannedDocument);
    hasScannedDocument = true;
    if (activeLanguage === 'zh-CN') return;

    observer = new MutationObserver((mutations) => {
      if (!observer) return;
      pendingMutations.push(...mutations);
      scheduleFlush();
    });

    observer.observe(document.body, {
      attributes: true,
      attributeFilter: [...TRANSLATED_ATTRIBUTES],
      characterData: true,
      childList: true,
      subtree: true,
    });
  };

  const ensureTranslationPack = (value: AppLanguage): void => {
    if (value === 'en-US' && !englishTranslationsReady.value) {
      void preloadEnglishTranslations().catch((error: unknown) => {
        warnBoundaryIssue('i18n', '英文翻译表加载失败，暂保持原文', error);
      });
    }
    if (value === 'zh-TW' && !traditionalConverterReady.value) {
      void preloadTraditionalConverters().catch((error: unknown) => {
        warnBoundaryIssue('i18n', '繁简转换词典加载失败，暂保持原文', error);
      });
    }
  };

  watch(
    [language, englishTranslationsReady, traditionalConverterReady],
    ([value]) => {
      if (typeof document === 'undefined') return;
      ensureTranslationPack(value);
      // 语言包加载期间也让观察器保持工作：加载完成后 ready ref 会再次触发本 watch，
      // 对整棵 DOM 强制重译；加载失败时也不会让后续动态节点失去翻译。
      startObserver(value);
    },
    { immediate: true },
  );

  if (getCurrentScope()) {
    onScopeDispose(stopObserver);
  }
}
