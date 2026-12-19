import { exactEnglishTranslations } from './englishExactTranslations';
import { dynamicEnglishTranslations } from './englishDynamicTranslations';

const containsHan = (value: string) => /[\u3400-\u9fff\uf900-\ufaff]/.test(value);
const countHan = (value: string) =>
  (value.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;

export const toEnglish = (text: string): string => {
  if (!text || !containsHan(text)) return text;

  const leading = text.match(/^\s*/)?.[0] ?? '';
  const trailing = text.match(/\s*$/)?.[0] ?? '';
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized) return text;

  const exact = exactEnglishTranslations[normalized];
  if (exact) return `${leading}${exact}${trailing}`;

  // 部分通用规则（如 `^已(.+)$`、`^(.+) 首$`）会先匹配到更长的专用文案，
  // 只翻译掉一个词头/词尾并留下中文。遇到仍有中文的结果时继续寻找更完整的规则，
  // 取残留中文最少的一条；完全翻干净的结果直接返回，保持常见路径的速度。
  let bestPartial: string | null = null;
  let bestPartialHan = Number.POSITIVE_INFINITY;
  for (const rule of dynamicEnglishTranslations) {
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
