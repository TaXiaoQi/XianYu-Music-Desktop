// Core 防漂移同步测试：桌面 MV 标识键表/判定 vs Core 生成的 fixture
// （fixtures/core/mv_id_vectors.json），以及自动同步触发面防抖/域映射
// （fixtures/core/sync_trigger_vectors.json）。
// Core 单点：src/music/mv_id.rs 与 src/sync/trigger_policy.rs；再生成命令见
// fixture 内 regenerate 字段。参照 coreFixtureSync.test.ts 模式。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MV_ID_KEYS, hasMvIdentityHintRaw } from '../../composables/useBilibiliVideoBackground';

// 相对本测试文件（src/services/domain/）解析，避免依赖运行 cwd。
function loadFixture(name: string): any {
    const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
    return JSON.parse(raw);
}

const mvFixture = loadFixture('mv_id_vectors.json');
const triggerFixture = loadFixture('sync_trigger_vectors.json');

// 桌面镜像：返回首个有效 (key, value)，与 Core extract_mv_id 对齐
// （桌面输入是 song.rawData，即合并语义下 fixture song 的 rawData ?? song 本身）。
function desktopExtract(song: any): { key: string; value: string } | null {
    const raw = song.rawData && typeof song.rawData === 'object' ? song.rawData : song;
    for (const key of MV_ID_KEYS) {
        const v = (raw as Record<string, unknown>)[key];
        if (v === null || v === undefined) continue;
        const s = typeof v === 'string' ? v.trim() : String(v);
        if (s && s !== '0' && s.toLowerCase() !== 'false' && s.toLowerCase() !== 'null') {
            return { key, value: s };
        }
    }
    return null;
}

describe('桌面 MV 标识键表与 Core fixture 一致（mv_id_vectors.json）', () => {
    it('键序表逐键一致', () => {
        expect(MV_ID_KEYS).toEqual(mvFixture.mv_id_keys as string[]);
    });

    it('向量逐条一致（优先级/占位值/rawData 形态）', () => {
        for (const v of mvFixture.vectors as Array<Record<string, any>>) {
            const hit = desktopExtract(v.song);
            const wantKey = v.expected_hit_key as string | null;
            expect(hit?.key ?? null, `key ${JSON.stringify(v.song)}`).toBe(wantKey);
            if (wantKey) {
                expect(hit!.value, `value ${wantKey}`).toBe(v.expected_hit_value as string);
            }
            expect(hit !== null, `hint ${JSON.stringify(v.song)}`).toBe(v.expected_hint as boolean);
        }
    });

    it('判定函数（裸 map 版）与向量 hint 一致', () => {
        for (const v of mvFixture.vectors as Array<Record<string, any>>) {
            const song = v.song as Record<string, unknown>;
            const raw = song.rawData && typeof song.rawData === 'object' ? song.rawData : song;
            expect(hasMvIdentityHintRaw(raw as Record<string, unknown>), JSON.stringify(v.song)).toBe(
                v.expected_hint as boolean,
            );
        }
    });

    it('错误短文案/插件门控/探测缓存不下沉（端上保留清单一致）', () => {
        expect(mvFixture.not_sunk).toEqual(
            expect.arrayContaining([
                '错误短文案 _shortMvError/shortMvError：错误码枚举与播放器 UI 耦合，留在端上',
            ]),
        );
    });
});

describe('自动同步触发面与 Core fixture 一致（sync_trigger_vectors.json）', () => {
    it('防抖常量：Core 8s 与桌面 triggerSync 的 8000ms 一致', () => {
        // 桌面 autoSync.ts triggerSync 字面量 8000；fixture 锁 Core DIRTY_DEBOUNCE_SECS
        expect(triggerFixture.dirty_debounce_secs).toBe(8);
        const source = readFileSync(
            new URL('./autoSync.ts', import.meta.url),
            'utf-8',
        );
        expect(source).toContain('8000');
    });

    it('域标识字符串与桌面同步域口径一致', () => {
        expect(triggerFixture.domain_strings).toEqual([
            'playlists',
            'plugins',
            'favorites',
            'settings',
            'history',
            'cloud_creds',
        ]);
    });

    it('映射向量：已知类变更命中桌面触发面（collectionsStore 全量触发为超集）', () => {
        // 桌面现状：collectionsStore.$subscribe 不分域，任意集合变更整轮
        // performAutoSync（对歌单/插件/收藏域是超集）；fixture 向量只允许
        // 单分节，且分节须在域清单内。settings/history/cloud_creds 桌面不接
        // dirty 面（仅周期同步），记为已知分叉。
        const domainStrings = triggerFixture.domain_strings as string[];
        for (const v of triggerFixture.vectors as Array<{ change_kind: string; expected_sections: string[] }>) {
            const kind = v.change_kind;
            const isKnown = !['', 'playlists_changed', 'PLAYLIST_ADDED'].includes(kind);
            const isEndDirtyFacing = /^(playlist|plugin|favorite|favorites)/.test(kind);
            expect(v.expected_sections.length, kind).toBe(isKnown ? 1 : 0);
            for (const s of v.expected_sections) {
                expect(domainStrings, kind).toContain(s);
                if (isEndDirtyFacing) {
                    // 桌面全量触发面覆盖三业务域
                    expect(['playlists', 'plugins', 'favorites'], kind).toContain(s);
                }
            }
        }
        expect(triggerFixture.known_divergences).toEqual(
            expect.arrayContaining([
                expect.stringContaining('collectionsStore.$subscribe 不区分脏域'),
            ]),
        );
    });
});
