import { describe, expect, it } from 'vitest';
import { pinyin } from 'pinyin-pro';
import {
    compareByAlphabetIndex,
    getAlphabetIndexKey,
    sortItemsByAlphabetIndex,
} from './alphabetIndex';

// 原实现的纯函数参考写法（不经过缓存/共享 Collator），用于验证缓存与 Collator 重构不改变语义。
const refNormalizeIndex = (title: string | null | undefined): string => {
    let clean = String(title ?? '').trim().replace(/\u3000/g, ' ')
        .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
    while (/^[《》【】[\]()（）「」『』]/.test(clean)) {
        clean = clean.slice(1).trim();
    }
    return clean;
};

const refKey = (title: string | null | undefined): string => {
    const clean = refNormalizeIndex(title);
    if (!clean) return '#';
    const first = Array.from(clean)[0];
    if (/^\d$/.test(first)) return '0';
    if (/^[A-Za-z]$/.test(first)) return first.toUpperCase();
    const initial = pinyin(first, { pattern: 'first', toneType: 'none', type: 'string' }).trim()[0]?.toUpperCase();
    return initial && /^[A-Z]$/.test(initial) ? initial : '#';
};

const refSortKey = (title: string | null | undefined): string => {
    let clean = refNormalizeIndex(title);
    let changed = true;
    const pairs: Array<[string, string]> = [['《', '》'], ['【', '】'], ['[', ']'], ['(', ')'], ['（', '）'], ['「', '」'], ['『', '』']];
    while (changed) {
        changed = false;
        for (const [o, c] of pairs) {
            if (clean.length >= 2 && clean.startsWith(o) && clean.endsWith(c)) {
                clean = clean.slice(1, -1).trim();
                changed = true;
                break;
            }
        }
    }
    return pinyin(clean.replace(/[《》【】[\]()（）「」『』]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase(), {
        toneType: 'none', nonZh: 'consecutive', type: 'string',
    }).toLowerCase().trim();
};

describe('alphabetIndex', () => {
    it('derives expected index buckets for digits, ascii, pinyin, wraps and fullwidth', () => {
        expect(getAlphabetIndexKey('123 Go')).toBe('0');
        expect(getAlphabetIndexKey('hello')).toBe('H');
        expect(getAlphabetIndexKey('《晴天》')).toBe('Q');
        expect(getAlphabetIndexKey('【蓝天】')).toBe('L');
        expect(getAlphabetIndexKey('１２３测试')).toBe('0');
        expect(getAlphabetIndexKey('（童话）')).toBe('T');
        expect(getAlphabetIndexKey('')).toBe('#');
        expect(getAlphabetIndexKey(null)).toBe('#');
        expect(getAlphabetIndexKey('♪♪')).toBe('#');
    });

    it('matches reference alphabet sorting on a large mixed corpus (cache warm + cold)', () => {
        const families = ['林', '陈', '王', '李', '张', '刘', '杨', '黄', 'Alice', 'bob', '10', '2', '♪'];
        const cores = ['《晴天》', '【后来】', '夜曲', 'Song 2', 'song 10', '童话（Live）', '『理想』', '「平凡」', 'A/B', '音乐', ''];
        const titles = Array.from({ length: 1200 }, (_, i) =>
            `${families[i % families.length]} ${cores[(i * 7) % cores.length]} ${(i * 17) % 211}`);

        const refSorted = titles
            .map((title, position) => ({ title, position, k: refKey(title), sk: refSortKey(title) }))
            .sort((a, b) => {
                const ai = refKeyOrder(a.k);
                const bi = refKeyOrder(b.k);
                if (a.k !== b.k) return ai - bi;
                return a.sk.localeCompare(b.sk, 'en', { numeric: true, sensitivity: 'base' }) || a.position - b.position;
            })
            .map(entry => entry.title);

        expect(sortItemsByAlphabetIndex(titles, s => s)).toEqual(refSorted);
        // 第二次（全部命中缓存）结果必须一致
        expect(sortItemsByAlphabetIndex(titles, s => s)).toEqual(refSorted);

        const refComparator = [...titles].sort((a, b) => {
            const ka = refKey(a); const kb = refKey(b);
            const orderA = ['0', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), '#'].indexOf(ka);
            const orderB = ['0', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), '#'].indexOf(kb);
            return (orderA - orderB) || refSortKey(a).localeCompare(refSortKey(b), 'en', { numeric: true, sensitivity: 'base' });
        });
        expect([...titles].sort(compareByAlphabetIndex)).toEqual(refComparator);
    });
});

const refKeyOrder = (key: string) => ['0', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), '#'].indexOf(key);
