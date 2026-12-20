import { httpFetch, type WyTrackMetaPatch } from './playlistImportBase';
import { asRawRecord } from './pluginRawData';

// 歌单导入内置实现已下沉 Rust（src-tauri music/playlist_fetcher/kw.rs），
// 本文件仅保留 TrackMeta 富字段补齐链路（fetchKwTrackMetaByIds）。

async function buildKwSheetIndex(sheetId: string): Promise<Map<string, number>> {
  const index = new Map<string, number>();
  if (!/^\d+$/.test(sheetId)) return index;
  try {
    const resp = await httpFetch(
      `http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${sheetId}&pn=0&rn=1000` +
      `&encode=utf8&keyset=pl2012&vipver=MUSIC_9.1.1.2_BCS2&newver=1`,
      'GET',
      { Referer: 'https://www.kuwo.cn/' },
    );
    const body = asRawRecord(resp.body);
    if (!body || body.result !== 'ok') return index;
    const musiclist = Array.isArray(body.musiclist) ? body.musiclist : [];
    for (const trackValue of musiclist) {
      const track = asRawRecord(trackValue);
      if (!track) continue;
      const rid = String(track.id ?? '').replace(/^MUSIC_/i, '');
      const sec = parseInt(String(track.duration || '0'), 10) || 0;
      if (rid && sec > 0) index.set(rid, sec * 1000);
    }
  } catch { /* 失败走逐首兜底 */ }
  return index;
}

async function buildKwArtistIndex(artistId: string): Promise<Map<string, number>> {
  const index = new Map<string, number>();
  if (!/^\d+$/.test(artistId)) return index;
  for (let pn = 0; pn < 5; pn++) {
    try {
      const resp = await httpFetch(
        `http://search.kuwo.cn/r.s?pn=${pn}&rn=100&artistid=${artistId}&stype=artist2music` +
        `&sortby=0&alflac=1&show_copyright_off=1&pcmp4=1&encoding=utf8&plat=pc` +
        `&thost=search.kuwo.cn&vipver=MUSIC_9.1.1.2_BCS2&devid=38668888&newver=1&pcjson=1`,
        'GET',
        { Referer: 'https://www.kuwo.cn/' },
      );
      const text = typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body);
      const parsed: unknown = JSON.parse(String(text).replace(/'/g, '"'));
      const body = asRawRecord(parsed);
      const list = Array.isArray(body?.musiclist) ? body.musiclist : [];
      for (const trackValue of list) {
        const track = asRawRecord(trackValue);
        if (!track) continue;
        const rid = String(track.musicrid ?? '').replace(/^MUSIC_/i, '');
        const sec = parseInt(String(track.duration || '0'), 10) || 0;
        if (rid && sec > 0) index.set(rid, sec * 1000);
      }
      const total = Number(body?.total) || 0;
      if ((pn + 1) * 100 >= total || list.length === 0) break;
    } catch { break; }
  }
  return index;
}

export async function fetchKwTrackMetaByIds(
  items: { id: string; title?: string; artist?: string }[],
  opts?: {
    sheetId?: string;
    artistId?: string;
    onPatches?: (patches: ReadonlyMap<string, WyTrackMetaPatch>) => void;
  },
): Promise<Map<string, WyTrackMetaPatch>> {
  const patches = new Map<string, WyTrackMetaPatch>();
  const validItems = items.filter(item => /^\d+$/.test(item.id));
  if (validItems.length === 0) return patches;

  const batchIndex = new Map<string, number>();
  if (opts?.sheetId) {
    for (const [rid, ms] of await buildKwSheetIndex(opts.sheetId)) batchIndex.set(rid, ms);
  }
  if (opts?.artistId) {
    for (const [rid, ms] of await buildKwArtistIndex(opts.artistId)) batchIndex.set(rid, ms);
  }
  for (const item of validItems) {
    const ms = batchIndex.get(item.id);
    if (ms) patches.set(item.id, { coverUrl: '', durationMs: ms });
  }
  opts?.onPatches?.(patches);

  const CONCURRENCY = 3;
  const fetchOne = async (rid: string): Promise<WyTrackMetaPatch | null> => {
    try {
      const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const resp = await httpFetch(
        `https://www.kuwo.cn/api/www/music/musicInfo?mid=${rid}&httpsStatus=1&reqId=${reqId}`,
        'GET',
        {
          csrf: 'ABCDEF',
          Cookie: 'kw_token=ABCDEF',
          Referer: 'https://www.kuwo.cn/',
        },
      );
      const data = asRawRecord(asRawRecord(resp.body)?.data);
      if (!data) return null;
      const durationSec = Number(data.duration) || 0;
      const pic = String(data.pic || data.albumpic || '');
      return {
        coverUrl: pic ? pic.replace(/^http:\/\//i, 'https://') : '',
        durationMs: durationSec > 0 ? durationSec * 1000 : 0,
      };
    } catch {
      return null;
    }
  };

  const leftover = validItems.filter(item => !patches.get(item.id)?.durationMs).slice(0, 40);
  let cursor = 0;
  const worker = async () => {
    while (cursor < leftover.length) {
      const item = leftover[cursor++];
      const patch = await fetchOne(item.id);
      if (patch) patches.set(item.id, patch);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, leftover.length) }, () => worker()),
  );
  if (leftover.length > 0) opts?.onPatches?.(patches);

  const missing = validItems.filter(item => {
    const p = patches.get(item.id);
    return !p || !p.durationMs;
  }).filter(item => item.title).slice(0, 40);
  if (missing.length > 0) {
    let rsCursor = 0;
    const rsWorker = async () => {
      while (rsCursor < missing.length) {
        const item = missing[rsCursor++];
        try {
          const url =
            `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(item.title!)}` +
            `&pn=0&rn=30&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1` +
            `&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1`;
          const resp = await httpFetch(url, 'GET', { Referer: 'https://www.kuwo.cn/' });
          const text = typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body);
          const parsed: unknown = JSON.parse(String(text).replace(/'/g, '"'));
          const abslistRaw = asRawRecord(parsed)?.abslist;
          const abslist = Array.isArray(abslistRaw) ? abslistRaw : [];
          const hit = abslist
            .map((entry) => asRawRecord(entry))
            .find((entry) => String(entry?.MUSICRID || '').replace('MUSIC_', '') === item.id);
          if (hit) {
            const durationSec = parseInt(String(hit.DURATION ?? '0'), 10) || 0;
            if (durationSec > 0) {
              patches.set(item.id, { coverUrl: '', durationMs: durationSec * 1000 });
            }
          }
        } catch { /* 逐首失败忽略 */ }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, missing.length) }, () => rsWorker()),
    );
    opts?.onPatches?.(patches);
  }

  return patches;
}
