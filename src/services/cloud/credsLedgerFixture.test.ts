// Core 防漂移同步测试：网盘凭据账本（cloudCredentialsStore / cloudTypes）
// vs Core 生成的 fixture（fixtures/core/creds_ledger_vectors.json）。
// fixture 由 cargo test --test creds_localfirst_fixtures 生成（Core
// src/cloud/creds_ledger.rs）；再生成命令见 fixture 内 regenerate 字段。
// 运行时保持桌面端本地实现，本测试仅锁语义：schema 容错、双时钟待上传
// 门控、v2 LWW / v1 并集合并与 Core 单点一致。
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { CloudCredentialsStore } from './cloudCredentialsStore';
import { CloudAccount } from './cloudTypes';

function loadFixture(name: string): any {
  const raw = readFileSync(new URL(`../../../fixtures/core/${name}`, import.meta.url), 'utf-8');
  return JSON.parse(raw);
}

const fixture = loadFixture('creds_ledger_vectors.json');

// vitest 环境 node：补最小 localStorage 桩（store 落盘契约）
const backing = new Map<string, string>();
beforeAll(() => {
  (globalThis as any).localStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => void backing.set(k, String(v)),
    removeItem: (k: string) => void backing.delete(k),
  };
});

// 跨设备密封串构造（与 store._syncKey/_sealWithKey 同派生）
async function seal(payload: Record<string, unknown> | unknown[], ciyuanxiId: string): Promise<string> {
  const CryptoJS: any = (await import('crypto-js')).default ?? (await import('crypto-js'));
  const key = CryptoJS.SHA256(`cloud_creds.v1:${ciyuanxiId}`);
  const iv = CryptoJS.lib.WordArray.random(16);
  const plain = CryptoJS.enc.Utf8.parse(JSON.stringify(payload));
  const enc = CryptoJS.AES.encrypt(plain, key, { iv, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 });
  return `xy1:${CryptoJS.enc.Base64.stringify(iv)}:${enc.ciphertext.toString(CryptoJS.enc.Base64)}`;
}

describe('凭据账本与 Core fixture 一致（creds_ledger_vectors.json）', () => {
  it('常量单点：防抖 3s / 密封前缀 / 保留键', () => {
    expect(fixture.constants.upload_debounce_secs).toBe(3);
    expect(fixture.constants.seal_prefix).toBe('xy1:');
    expect(fixture.constants.reserved_keys).toEqual(['__ts__', '__fsel__', '__fnames__']);
    expect(fixture.constants.sync_meta_key).toBe('xianyu.cloud.creds.sync_meta.v1');
  });

  it('schema 容错向量：CloudAccount.fromJson 与 Core 归一结果一致', () => {
    for (const v of fixture.schema_vectors as Array<{ valid: boolean; normalized: any | null }>) {
      if (!v.valid) continue; // 非对象条目两端均不入账（桌面 filter object 后跳过）
      const norm = v.normalized;
      const a = CloudAccount.fromJson({
        provider: norm.provider,
        accountId: norm.accountId,
        nickname: norm.nickname,
        cred: norm.cred,
        boundAt: norm.boundAt,
      });
      expect(a.toJson()).toEqual(norm);
    }
  });

  it('遗留兜底账号 ID 判定：12 位小写 hex（两端正则 ^[0-9a-f]{12}$）', () => {
    const re = /^[0-9a-f]{12}$/;
    for (const v of fixture.legacy_id_vectors as Array<{ account_id: string; expected: boolean }>) {
      expect(re.test(v.account_id), `id ${v.account_id}`).toBe(v.expected);
    }
  });

  it('双时钟待上传门控：changeAt!=null 且 changeAt!=syncedAt（防抖走 timer，时钟判定等价）', async () => {
    const store = CloudCredentialsStore.instance;
    // 从未变更
    backing.delete('xianyu.cloud.creds.sync_meta.v1');
    (store as any)._meta = null;
    let meta = await store.syncMeta();
    for (const v of fixture.needs_upload_vectors as Array<{ case: string; meta: any; expected: boolean }>) {
      if (v.case !== 'never_changed') continue;
      const dirty = meta.changeAt != null && meta.changeAt !== meta.syncedAt;
      expect(dirty, v.case).toBe(v.expected);
    }
    // 已对齐（markSynced 后）
    backing.set('xianyu.cloud.creds.sync_meta.v1', JSON.stringify({ changeAt: 100, syncedAt: 100 }));
    (store as any)._meta = null;
    meta = await store.syncMeta();
    expect(meta.changeAt !== null && meta.changeAt !== meta.syncedAt).toBe(false);
    // 未对齐（有脏变更）
    backing.set('xianyu.cloud.creds.sync_meta.v1', JSON.stringify({ changeAt: 200, syncedAt: 100 }));
    (store as any)._meta = null;
    meta = await store.syncMeta();
    expect(meta.changeAt !== null && meta.changeAt !== meta.syncedAt).toBe(true);
    // markSynced 对齐语义
    await store.markSynced(200);
    meta = await store.syncMeta();
    expect(meta).toEqual({ changeAt: 200, syncedAt: 200 });
  });

  it('LWW 与合并语义：v2 整体替换 / 本地较新跳过 / 旧格式并集', async () => {
    const store = CloudCredentialsStore.instance;
    const uid = 'fixture-uid-1';
    const entry = (id: string, nick: string, boundAt: number) => ({
      provider: 'baidu', accountId: id, nickname: nick,
      cred: { cookie: 'c' }, boundAt,
    });

    // v1：本地从未变更 → 旧格式并集合并（无 __ts__），applied=true changed=true
    let res = await store.importFromSync(await seal({ baidu: [entry('a', '张三', 100)] }, uid), uid);
    expect(res).toEqual({ applied: true, changed: true });
    expect((await store.accountsFor('baidu')).map((a) => a.accountId)).toEqual(['a']);

    // 同 id upsert（旧格式第二次导入覆盖凭据，不叠加）
    res = await store.importFromSync(await seal({ baidu: [entry('a', '张三', 100)] }, uid), uid);
    expect(res.changed).toBe(false);
    expect((await store.accountsFor('baidu')).length).toBe(1);

    // 本地脏变更（saveAccount 推 changeAt=now）
    await store.saveAccount(new CloudAccount({ provider: 'baidu', accountId: 'local-new', nickname: '新', cred: { cookie: 'n' }, boundAt: new Date(300) }));
    const dirtyMeta = await store.syncMeta();
    expect(dirtyMeta.changeAt).not.toBeNull();

    // v2：云端 ts 比本地 changeAt 旧 → skip（applied=false，本地内容不动）
    const oldTs = (dirtyMeta.changeAt as number) - 1000;
    res = await store.importFromSync(await seal({ __ts__: oldTs, baidu: [entry('a', '云端旧', 1)] }, uid), uid);
    expect(res).toEqual({ applied: false, changed: false });
    const kept = await store.accountsFor('baidu');
    expect(kept.some((a) => a.nickname === '云端旧')).toBe(false);

    // v2：云端较新 → 整体替换（解绑传播），双钟对齐 cloudTs
    const newTs = (dirtyMeta.changeAt as number) + 1000;
    res = await store.importFromSync(await seal({ __ts__: newTs, quark: [entry('q1', '阿夸', 5)] }, uid), uid);
    expect(res).toEqual({ applied: true, changed: true });
    expect((await store.accountsFor('baidu')).length).toBe(0);
    const q = await store.accountsFor('quark');
    expect(q.map((a) => a.accountId)).toEqual(['q1']);
    const metaAfter = await store.syncMeta();
    expect(metaAfter).toEqual({ changeAt: newTs, syncedAt: newTs });

    // 顶层非对象 → 不应用（两端一致）
    res = await store.importFromSync(await seal(JSON.parse('[]') as any, uid), uid);
    expect(res).toEqual({ applied: false, changed: false });
  });

  it('已知分叉记录：旧格式合并桌面端做同昵称去重（Core 采用桌面超集）', () => {
    expect((fixture.known_divergences as string[]).some((d) => d.includes('同昵称去重'))).toBe(true);
  });
});
