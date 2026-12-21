import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  asPluginSearchResult,
  asPluginSearchResultList,
  asRawRecord,
  getLastPluginErrorText,
  pluginErrorText,
  setLastPluginError,
  toPluginRawItem,
} from './pluginRawData';

describe('pluginRawData runtime guards', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asRawRecord only accepts plain objects', () => {
    const obj = { a: 1 };
    expect(asRawRecord(obj)).toBe(obj);
    expect(asRawRecord(null)).toBeNull();
    expect(asRawRecord('text')).toBeNull();
    expect(asRawRecord([1, 2])).toBeNull();
  });

  it('toPluginRawItem keeps plain objects and warns on invalid values', () => {
    const raw = { id: 'raw-1' };
    expect(toPluginRawItem(raw)).toBe(raw);
    expect(toPluginRawItem(null)).toBeUndefined();
    expect(toPluginRawItem(undefined)).toBeUndefined();
    expect(toPluginRawItem('legacy-string')).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:pluginRawData]'),
      'legacy-string',
    );
  });

  it('asPluginSearchResult preserves present fields and fills gaps with fallbacks', () => {
    const nestedRaw = { id: 'nested-1', source: 'wy' };
    const result = asPluginSearchResult(
      {
        id: 123,
        name: 'Original',
        singer: 'Singer',
        img: 'https://cover.example/a.jpg',
        duration: '2500',
        platform: 'kg',
        rawData: nestedRaw,
      },
      { id: 'fallback', title: 'Fallback title', pluginId: 'plugin-1', duration: 999 },
    );

    expect(result).toMatchObject({
      id: '123',
      title: 'Original',
      name: 'Original',
      artist: 'Singer',
      album: '',
      coverUrl: 'https://cover.example/a.jpg',
      duration: 2500,
      platform: 'kg',
      platformId: '123',
      pluginId: 'plugin-1',
    });
    expect(result.rawData).toBe(nestedRaw);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('asPluginSearchResult uses supplied fallback for missing/invalid input', () => {
    const fallbackRaw = { id: 'fallback-raw' };
    const result = asPluginSearchResult('not-an-object', {
      id: 'fb-id',
      title: 'Fallback title',
      name: 'Fallback name',
      duration: 42,
      rawData: fallbackRaw,
    });

    expect(result).toMatchObject({
      id: 'fb-id',
      title: 'Fallback title',
      name: 'Fallback name',
      artist: '',
      album: '',
      duration: 42,
      platformId: '',
    });
    expect(result.rawData).toBe(fallbackRaw);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:pluginSearchResult]'),
      'not-an-object',
    );
  });

  it('asPluginSearchResult does not let fallback.name override a present name', () => {
    const result = asPluginSearchResult({ name: 'Record name' }, { name: 'Fallback name' });
    expect(result.name).toBe('Record name');
    expect(result.title).toBe('Record name');
  });

  it('asPluginSearchResultList maps arrays and warns for invalid containers', () => {
    const list = asPluginSearchResultList([{ id: 'a', title: 'A' }, null]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: 'a', title: 'A' });
    expect(list[1]).toMatchObject({ id: '', title: '' });

    expect(asPluginSearchResultList(null)).toEqual([]);
    expect(asPluginSearchResultList({ data: [] })).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:pluginSearchResult]'),
      { data: [] },
    );
  });

  it('formats plugin errors and stores the last trimmed error', () => {
    expect(pluginErrorText(new Error('boom'))).toBe('boom');
    expect(pluginErrorText('plain')).toBe('plain');
    expect(pluginErrorText({ code: 1 })).toBe('[object Object]');

    setLastPluginError('  load failed  ');
    expect(getLastPluginErrorText()).toBe('load failed');
    setLastPluginError('');
    expect(getLastPluginErrorText()).toBe('');
  });
});
