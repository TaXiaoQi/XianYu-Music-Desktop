import { ref } from 'vue';

import type { AppLanguage } from '../../types';

type ConverterFn = (text: string) => string;
type ConverterFactory = (options: { from: string; to: string }) => ConverterFn;

let converter: ConverterFn | null = null;
let reverseConverter: ConverterFn | null = null;
let loadPromise: Promise<void> | null = null;

/** OpenCC 词典体积较大（约 1MB），仅繁体界面需要；加载完成后触发界面重译。 */
export const traditionalConverterReady = ref(false);

const conversionCache = new Map<string, string>();
const MAX_CACHE_ENTRIES = 5000;
const MAX_CACHEABLE_LENGTH = 64;

export function preloadTraditionalConverters(): Promise<void> {
  if (converter && reverseConverter) return Promise.resolve();
  if (loadPromise) return loadPromise;
  loadPromise = Promise.all([
    import('opencc-js/cn2t'),
    import('opencc-js/t2cn'),
  ])
    .then(([cn2t, t2cn]) => {
      converter = (cn2t.Converter as ConverterFactory)({ from: 'cn', to: 'twp' });
      reverseConverter = (t2cn.Converter as ConverterFactory)({ from: 'twp', to: 'cn' });
      traditionalConverterReady.value = true;
    })
    .catch((error: unknown) => {
      loadPromise = null;
      throw error;
    });
  return loadPromise;
}

function containsHan(text: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
}

export function toTraditional(text: string): string {
  void traditionalConverterReady.value;
  if (!text || !containsHan(text)) return text;

  if (!converter) {
    void preloadTraditionalConverters().catch(() => {});
    return text;
  }

  const cacheable = text.length <= MAX_CACHEABLE_LENGTH;
  if (cacheable) {
    const cached = conversionCache.get(text);
    if (cached !== undefined) return cached;
  }

  const converted = converter(text);

  if (cacheable) {
    if (conversionCache.size >= MAX_CACHE_ENTRIES) {
      conversionCache.clear();
    }
    conversionCache.set(text, converted);
  }

  return converted;
}

export function isTraditionalLanguage(language: AppLanguage): boolean {
  return language === 'zh-TW';
}

const reverseConversionCache = new Map<string, string>();

export function toSimplified(text: string): string {
  void traditionalConverterReady.value;
  if (!text || !containsHan(text)) return text;

  if (!reverseConverter) {
    void preloadTraditionalConverters().catch(() => {});
    return text;
  }

  const cacheable = text.length <= MAX_CACHEABLE_LENGTH;
  if (cacheable) {
    const cached = reverseConversionCache.get(text);
    if (cached !== undefined) return cached;
  }

  const converted = reverseConverter(text);

  if (cacheable) {
    if (reverseConversionCache.size >= MAX_CACHE_ENTRIES) {
      reverseConversionCache.clear();
    }
    reverseConversionCache.set(text, converted);
  }

  return converted;
}
