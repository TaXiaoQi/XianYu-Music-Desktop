import { ref } from 'vue';

type ExactEnglishTranslations = typeof import('./englishExactTranslations')['exactEnglishTranslations'];
type DynamicEnglishTranslations = typeof import('./englishDynamicTranslations')['dynamicEnglishTranslations'];

let exactEnglishTranslations: ExactEnglishTranslations | null = null;
let dynamicEnglishTranslations: DynamicEnglishTranslations | null = null;
let loadPromise: Promise<void> | null = null;

/** 英文精确/动态翻译表体积较大，仅英文界面需要；加载完成后触发界面重译。 */
export const englishTranslationsReady = ref(false);

export function preloadEnglishTranslations(): Promise<void> {
  if (exactEnglishTranslations && dynamicEnglishTranslations) return Promise.resolve();
  if (loadPromise) return loadPromise;
  loadPromise = Promise.all([
    import('./englishExactTranslations'),
    import('./englishDynamicTranslations'),
  ])
    .then(([exactModule, dynamicModule]) => {
      exactEnglishTranslations = exactModule.exactEnglishTranslations;
      dynamicEnglishTranslations = dynamicModule.dynamicEnglishTranslations;
      englishTranslationsReady.value = true;
    })
    .catch((error: unknown) => {
      loadPromise = null;
      throw error;
    });
  return loadPromise;
}

const containsHan = (value: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(value);
const countHan = (value: string) =>
  (value.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;

export const toEnglish = (text: string): string => {
  void englishTranslationsReady.value;
  if (!text || !containsHan(text)) return text;

  const exact = exactEnglishTranslations;
  const dynamic = dynamicEnglishTranslations;
  if (!exact || !dynamic) {
    void preloadEnglishTranslations().catch(() => {});
    return text;
  }

  const leading = text.match(/^\s*/)?.[0] ?? '';
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized) return text;

  const exactMatch = exact[normalized];
  if (exactMatch) return `${leading}${exactMatch}${trailing}`;

  // 部分通用规则（如 `^已(.+)$`、`^(.+) 首$`）会先匹配到更长的专用文案，
  // 只翻译掉一个词头/词尾并留下中文。遇到仍有中文的结果时继续寻找更完整的规则，
  // 取残留中文最少的一条；完全翻干净的结果直接返回，保持常见路径的速度。
  let bestPartial: string | null = null;
  let bestPartialHan = Number.POSITIVE_INFINITY;
  for (const rule of dynamic) {
    const matches = normalized.match(rule.pattern);
    if (!matches) continue;
    const translated = rule.replace(...matches);
    const han = countHan(translated);
    if (han === 0) {
      return `${leading}${translated}${trailing}`;
    }
    if (han < bestPartialHan) {
      bestPartialHan = han;
      bestPartial = translated;
    }
  }
  if (bestPartial !== null) {
    return `${leading}${bestPartial}${trailing}`;
  }

  return text;
};

export const hasEnglishTranslation = (text: string): boolean => (
  toEnglish(text) !== text
);
