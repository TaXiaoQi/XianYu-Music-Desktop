import { describe, expect, it } from 'vitest';
import type { Song } from '../../types';
import { compareSongPathsByTrackNumber } from './playerLibraryViewShared';
import { orderPathsByAlbumDetailMode, orderPathsBySortMode } from './viewSortOrdering';
import type { AlbumDetailSortMode, LocalSortMode, PlaylistSortMode } from '../../services/storage/playerStorage';

const textRule = (mode: string) => {
    if (mode === 'title') return (s?: Song) => s?.title || s?.name || '';
    if (mode === 'artist') return (s?: Song) => s?.artist || '';
    if (mode === 'name') return (s?: Song) => s?.name || '';
    return null;
};

// 原实现的参考排序（zh-CN localeCompare + 原路径比较器）
function refOrder(paths: string[], mode: string, map: Map<string, Song>): string[] {
    const out = [...paths];
    const rule = textRule(mode);
    if (rule) {
        return out.sort((l, r) => rule(map.get(l)).localeCompare(rule(map.get(r)), 'zh-CN'));
    }
    if (mode === 'added_at' || mode === 'added_at_asc' || mode === 'file_modified_at' || mode === 'file_modified_at_asc') {
        const field = mode.startsWith('added') ? 'added_at' : 'file_modified_at';
        const asc = mode.endsWith('_asc');
        const read = (p: string) => map.get(p)?.[field] || 0;
        return out.sort((l, r) => asc ? read(l) - read(r) : read(r) - read(l));
    }
    if (mode === 'track_number' || mode === 'track_number_desc') {
        const dir = mode === 'track_number_desc' ? -1 : 1;
        return out.sort((l, r) => dir * compareSongPathsByTrackNumber(l, r, map));
    }
    return out;
}

describe('viewSortOrdering', () => {
    it('matches original ordering across modes, ties, missing songs and track metadata', () => {
        let seed = 1234567;
        const rand = (max: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % max; };
        const titles = ['晴天', '后来', '夜曲', 'song 2', 'Song 10', '童话', 'A', 'a', ''];
        const artists = ['周杰伦', '林俊杰', '张三', 'artist b', 'Artist A', ''];
        const paths = Array.from({ length: 1600 }, (_, i) => `p/${i}-${rand(50)}`);
        const map = new Map<string, Song>();
        paths.forEach((p, i) => {
            if (i % 97 === 0) return; // 部分路径故意不在索引中
            map.set(p, {
                path: p,
                name: `${titles[i % titles.length]} ${rand(12)}`,
                title: i % 5 === 0 ? '' : titles[i % titles.length],
                artist: artists[i % artists.length],
                added_at: i % 7 === 0 ? 0 : rand(500),
                file_modified_at: rand(300),
                track_number: ['1', '2', '10', '1/12', ' 03 ', '', 'abc', undefined][i % 8] as string | undefined,
                disc_number: ['1', '2', '', '0/2', undefined][i % 5] as string | undefined,
            } as Song);
        });
        // 打乱输入
        const input = [...paths].sort(() => rand(3) - 1);
        const snapshot = [...input];

        const localModes: Array<LocalSortMode | PlaylistSortMode> = ['title', 'artist', 'name', 'added_at', 'added_at_asc', 'file_modified_at', 'file_modified_at_asc'];
        for (const mode of localModes) {
            expect(orderPathsBySortMode(input, mode, map), mode).toEqual(refOrder(input, mode, map));
        }
        const albumModes: AlbumDetailSortMode[] = ['track_number', 'track_number_desc', 'title', 'artist', 'added_at'];
        for (const mode of albumModes) {
            expect(orderPathsByAlbumDetailMode(input, mode, map), mode).toEqual(refOrder(input, mode, map));
        }
        expect(input).toEqual(snapshot); // 不修改入参数组
    });
});
