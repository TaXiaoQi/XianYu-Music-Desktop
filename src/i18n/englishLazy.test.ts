import { describe, expect, it } from 'vitest';

import {
  englishTranslationsReady,
  preloadEnglishTranslations,
  toEnglish,
} from './english';

describe('lazy English translation pack', () => {
  it('does not load the pack at module init and translates after preload', async () => {
    expect(englishTranslationsReady.value).toBe(false);

    const source = '播放队列为空';
    expect(toEnglish(source)).toBe(source);

    await preloadEnglishTranslations();
    expect(englishTranslationsReady.value).toBe(true);
    expect(toEnglish(source)).toBe('The play queue is empty');
  });
});
