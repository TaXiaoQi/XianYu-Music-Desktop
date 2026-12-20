import { decodeName, formatSingerName } from '../../utils/musicFormat';
import {
  firstValue,
  formatPlayTime,
  httpGetJson,
  httpPostJson,
  sizeFormate,
  zzcSign,
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { asRawRecord, pluginErrorText } from './pluginRawData';


// ==================== TX (QQ音乐) Search ====================

export function txHandleResult(rawList: unknown[]): LxSearchResultItem[] {
  if (!rawList || !Array.isArray(rawList)) return [];
  const list: LxSearchResultItem[] = [];
  rawList.forEach(rawItem => {
    const rawRecord = asRawRecord(rawItem);
    if (!rawRecord) return;
    const doc = asRawRecord(rawRecord.doc);
    const item = asRawRecord(rawRecord.song)
      ?? asRawRecord(rawRecord.songInfo)
      ?? asRawRecord(rawRecord.musicInfo)
      ?? asRawRecord(rawRecord.item)
      ?? asRawRecord(doc?.song)
      ?? doc
      ?? rawRecord;
    const songmid = String(firstValue(item, ['mid', 'songmid', 'songMid', 'strMediaMid', 'mediaMid', 'mediamid', 'song_mid', 'songMID', 'id', 'songid']) || '');
    const rawSongId = firstValue(item, ['id', 'songid', 'songId', 'songID']);
    const songId = typeof rawSongId === 'string' || typeof rawSongId === 'number' ? rawSongId : undefined;
    if (!songmid && songId === undefined) return;
    const types: LxSearchResultItem['types'] = [];
    const _types: LxSearchResultItem['_types'] = {};
    const file = asRawRecord(item.file) ?? {};
    const size128 = Number(file.size_128mp3);
    if (size128 > 0) {
      const size = sizeFormate(size128);
      types.push({ type: '128k', size });
      _types['128k'] = { size };
    }
    const size320 = Number(file.size_320mp3);
    if (size320 > 0) {
      const size = sizeFormate(size320);
      types.push({ type: '320k', size });
      _types['320k'] = { size };
    }
    const sizeFlac = Number(file.size_flac);
    if (sizeFlac > 0) {
      const size = sizeFormate(sizeFlac);
      types.push({ type: 'flac', size });
      _types.flac = { size };
    }
    const sizeHires = Number(file.size_hires);
    if (sizeHires > 0) {
      const size = sizeFormate(sizeHires);
      types.push({ type: 'flac24bit', size });
      _types.flac24bit = { size };
    }
    const sizeMaster = Number(file.size_master);
    if (sizeMaster > 0) {
      const size = sizeFormate(sizeMaster);
      types.push({ type: 'master', size });
      _types.master = { size };
    }
    const sizeAtmos = Number(file.size_atmos);
    if (sizeAtmos > 0) {
      const size = sizeFormate(sizeAtmos);
      types.push({ type: 'atmos', size });
      _types.atmos = { size };
    }
    const sizeDolby = Number(file.size_dolby);
    if (sizeDolby > 0) {
      const size = sizeFormate(sizeDolby);
      types.push({ type: 'dolby', size });
      _types.dolby = { size };
    }
    const album = asRawRecord(item.album) ?? asRawRecord(item.albumInfo) ?? asRawRecord(item.album_info) ?? {};
    const albumId = String(album.mid ?? firstValue(item, ['albumMid', 'albummid', 'album_mid', 'albumMID', 'albumid', 'albumId']) ?? '');
    const albumName = String(album.name ?? album.title ?? firstValue(item, ['albumName', 'albumname', 'album_name', 'albumTitle']) ?? '');
    const singer = (item.singer ?? item.singers ?? item.singerList ?? item.singerName ?? item.singername ?? item.singer_name ?? '') as string | unknown[];
    const strMediaMid = String(file.media_mid ?? firstValue(item, ['strMediaMid', 'mediaMid', 'mediamid', 'media_mid', 'mediaMID']) ?? '');
    const interval = Number(firstValue(item, ['interval', 'duration', 'time_public']) || 0);
    const displayName = firstValue(item, ['title', 'name', 'songname', 'songName', 'song_name']) || '';
    list.push({
      singer: formatSingerName(singer, 'name'),
      name: decodeName(String(displayName).replace(/<[^>]*>/g, '')),
      albumName,
      albumId,
      source: 'tx',
      interval: formatPlayTime(interval),
      songId,
      albumMid: albumId,
      strMediaMid,
      songmid,
      img: (albumId === '' || albumId === '空')
        ? (Array.isArray(item.singer) && item.singer[0]?.mid ? `https://y.gtimg.cn/music/photo_new/T001R500x500M000${item.singer[0].mid}.jpg` : null)
        : `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumId}.jpg`,
      types,
      _types,
    });
  });
  return list;
}

function pickArrayFromTxNode(node: unknown): unknown[] {
  if (Array.isArray(node)) return node;
  const record = asRawRecord(node);
  if (!record) return [];
  const direct = record.list
    ?? record.songlist
    ?? record.itemlist
    ?? record.items
    ?? record.item_song
    ?? record.item_audio
    ?? record.grp
    ?? record.song
    ?? record.songInfo
    ?? record.musicInfo
    ?? record.item
    ?? record.docs
    ?? record.records
    ?? record.results
    ?? record.result
    ?? record.value
    ?? record.values
    ?? record.data;
  return Array.isArray(direct) ? direct : [];
}

function pickTxDirectResultList(dr: unknown): unknown[] {
  if (!dr || typeof dr !== 'object') return [];
  const groups: unknown[] = Array.isArray(dr) ? dr : [dr];
  for (const g of groups) {
    const record = asRawRecord(g);
    if (!record) continue;
    const arr = pickArrayFromTxNode(record.grp ?? record.song ?? record.item_song ?? record.item_audio ?? g);
    if (arr.length > 0 && txHandleResult(arr).length > 0) return arr;
  }
  return [];
}

function findTxSongListDeep(root: unknown, maxDepth = 6): unknown[] {
  if (!root || typeof root !== 'object') return [];
  const seen = new WeakSet<object>();
  const queue: Array<{ node: unknown; depth: number }> = [{ node: root, depth: 0 }];

  while (queue.length > 0) {
    const { node, depth } = queue.shift()!;
    if (!node || typeof node !== 'object') continue;
    if (seen.has(node)) continue;
    seen.add(node);

    if (Array.isArray(node)) {
      if (node.length > 0 && txHandleResult(node).length > 0) return node;
      if (depth >= maxDepth) continue;
      for (const item of node.slice(0, 80)) {
        if (item && typeof item === 'object') queue.push({ node: item, depth: depth + 1 });
      }
      continue;
    }

    const record = node as Record<string, unknown>;
    const direct = pickArrayFromTxNode(node);
    if (direct.length > 0 && txHandleResult(direct).length > 0) return direct;
    if (depth >= maxDepth) continue;

    const priorityKeys = [
      'song', 'songlist', 'item_song', 'item_audio', 'grp',
      'direct_result', 'direct_result2', 'musicInfo', 'songInfo',
      'list', 'items', 'data', 'docs', 'records', 'result',
    ];
    for (const key of priorityKeys) {
      const child = record[key];
      if (child && typeof child === 'object') queue.push({ node: child, depth: depth + 1 });
    }
    for (const child of Object.values(record)) {
      if (child && typeof child === 'object') queue.push({ node: child, depth: depth + 1 });
    }
  }

  return [];
}

function describeTxSearchBody(body: unknown): Record<string, string[] | null> | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const pickKeys = (value: unknown) => (value && typeof value === 'object' ? Object.keys(value).slice(0, 30) : null);
  const directResult = asRawRecord(record.direct_result);
  const directResult2 = asRawRecord(record.direct_result2);
  return {
    item_song: pickKeys(record.item_song),
    item_audio: pickKeys(record.item_audio),
    direct_result: pickKeys(record.direct_result),
    direct_result2: pickKeys(record.direct_result2),
    direct_result_item_song: pickKeys(directResult?.item_song),
    direct_result2_item_song: pickKeys(directResult2?.item_song),
  };
}

function pickTxSearchRawList(data: unknown): unknown[] {
  const root = asRawRecord(data);
  const body = asRawRecord(root?.body);
  const bodySong = asRawRecord(body?.song);
  const bodySonglist = asRawRecord(body?.songlist);
  const bodyItemSong = asRawRecord(body?.item_song);
  const bodyItemAudio = asRawRecord(body?.item_audio);
  const directResult = asRawRecord(body?.direct_result);
  const directResult2 = asRawRecord(body?.direct_result2);
  const directResultSong = asRawRecord(directResult?.song);
  const directResultItemSong = asRawRecord(directResult?.item_song);
  const directResult2Song = asRawRecord(directResult2?.song);
  const directResult2ItemSong = asRawRecord(directResult2?.item_song);
  const dataSong = asRawRecord(root?.song);
  const dataSonglist = asRawRecord(root?.songlist);
  const dataItemSong = asRawRecord(root?.item_song);
  const candidates = [
    bodySong?.list,
    bodySong?.songlist,
    bodySong?.itemlist,
    bodySong?.items,
    bodySong?.item_song,
    bodySonglist?.list,
    bodySonglist?.songlist,
    bodySonglist?.itemlist,
    bodySonglist?.items,
    bodySonglist,
    bodyItemSong?.list,
    bodyItemSong,
    bodyItemAudio?.list,
    bodyItemAudio,
    directResultSong?.list,
    directResultItemSong?.list,
    directResultItemSong,
    directResult2Song?.list,
    directResult2ItemSong?.list,
    directResult2ItemSong,
    dataSong?.list,
    dataSong,
    dataSonglist?.list,
    dataSonglist,
    dataItemSong?.list,
    dataItemSong,
  ];

  for (const candidate of candidates) {
    const list = pickArrayFromTxNode(candidate);
    if (list.length > 0 && txHandleResult(list).length > 0) return list;
  }

  const direct = pickTxDirectResultList(body?.direct_result)
    ?? pickTxDirectResultList(body?.direct_result2);
  if (direct.length > 0) return direct;
  const directTop = pickTxDirectResultList(root?.direct_result)
    ?? pickTxDirectResultList(root?.direct_result2);
  if (directTop.length > 0) return directTop;

  return findTxSongListDeep(body ?? root);
}

function getTxSearchTotal(data: unknown, fallbackCount: number, limit: number): number {
  const root = asRawRecord(data);
  const meta = asRawRecord(root?.meta);
  const body = asRawRecord(root?.body);
  const song = asRawRecord(body?.song);
  const songlist = asRawRecord(body?.songlist);
  const total = meta?.estimate_sum
    ?? song?.totalnum
    ?? song?.total
    ?? song?.total_num
    ?? songlist?.totalnum
    ?? songlist?.total
    ?? songlist?.total_num
    ?? body?.total
    ?? fallbackCount;
  const numericTotal = Number(total);
  if (Number.isFinite(numericTotal) && numericTotal > 0) return numericTotal;
  return fallbackCount || limit;
}

function createTxSearchRequestData(str: string, page: number, limit: number) {
  return {
    comm: {
      ct: '11', cv: '14090508', v: '14090508', tmeAppID: 'qqmusic',
      phonetype: 'EBG-AN10', deviceScore: '553.47', devicelevel: '50', newdevicelevel: '20',
      rom: 'HuaWei/EMOTION/EmotionUI_14.2.0', os_ver: '12',
      OpenUDID: '0', OpenUDID2: '0', QIMEI36: '0', udid: '0', chid: '0', aid: '0',
      oaid: '0', taid: '0', tid: '0', wid: '0', uid: '0', sid: '0',
      modeSwitch: '6', teenMode: '0', ui_mode: '2', nettype: '1020', v4ip: '',
    },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicMobile',
      param: {
        search_type: 0,
        searchid: Math.random().toString().slice(2),
        query: str,
        page_num: page,
        num_per_page: limit,
        highlight: 0, nqc_flag: 0, multi_zhida: 0, cat: 2, grp: 1, sin: 0, sem: 0,
      },
    },
  };
}

async function requestTxSearch(str: string, page: number, limit: number): Promise<unknown> {
  const requestData = createTxSearchRequestData(str, page, limit);
  const sign = await zzcSign(JSON.stringify(requestData));
  const url = `https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`;
  return httpPostJson(url, JSON.stringify(requestData), {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 12; EBG-AN10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/107.0.5304.141 Mobile Safari/537.36',
    'Content-Type': 'application/json',
    'Referer': 'https://y.qq.com/',
  });
}

function randomTxDeviceGuid(): string {
  let value = '';
  for (let i = 0; i < 32; i++) value += Math.floor(Math.random() * 16).toString(16).toUpperCase();
  return value;
}

function randomTxDeviceWid(): string {
  let value = String(Math.floor(Math.random() * 9) + 1);
  while (value.length < 19) value += Math.floor(Math.random() * 10);
  return value;
}

function createTxDesktopSearchRequestData(str: string, page: number, limit: number) {
  return {
    comm: {
      _channelid: '0',
      _os_version: '6.2.9200-2',
      ct: '19',
      cv: '2151',
      guid: randomTxDeviceGuid(),
      patch: '118',
      psrf_access_token_expiresAt: 0,
      psrf_qqaccess_token: '',
      psrf_qqopenid: '',
      psrf_qqunionid: '',
      tmeAppID: 'qqmusic',
      tmeLoginType: 0,
      uin: '0',
      wid: randomTxDeviceWid(),
    },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        grp: 1,
        num_per_page: limit,
        page_num: page,
        query: str,
        remoteplace: 'txt.newclient.top',
        search_type: 0,
        searchid: `${randomTxDeviceGuid()}${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`,
      },
    },
  };
}

async function requestTxSearchDesktop(str: string, page: number, limit: number): Promise<unknown> {
  const requestData = createTxDesktopSearchRequestData(str, page, limit);
  const sign = await zzcSign(JSON.stringify(requestData));
  const url = `https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`;
  return httpPostJson(url, JSON.stringify(requestData), {
    'User-Agent': 'QQMusic 14090508(android 12)',
    'Content-Type': 'application/json',
    'Referer': 'https://y.qq.com/',
  });
}

async function txSearchWebFallback(str: string, page: number, limit: number): Promise<LxSearchResult> {
  const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&inCharset=utf-8&outCharset=utf-8&cr=1&platform=h5&catZhida=0&w=${encodeURIComponent(str)}&p=${page}&n=${limit}`;
  const result = await httpGetJson(url, {
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.0 Mobile/15E148 Safari/604.1',
    'Referer': 'https://y.qq.com/',
  });
  const resultRecord = asRawRecord(result);
  const resultData = asRawRecord(resultRecord?.data);
  const song = asRawRecord(resultData?.song);
  const rawList: unknown[] = Array.isArray(song?.list) ? song.list : [];
  const items = txHandleResult(rawList);
  if (items.length === 0) throw new Error('TX web fallback: 无有效歌曲');
  const total = Number(song?.totalnum || song?.num || rawList.length) || items.length;
  return {
    list: items,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'tx',
  };
}

function txBuildSearchResult(data: unknown, rawList: unknown[], limit: number): LxSearchResult {
  const list = txHandleResult(rawList);
  if (list.length === 0 && Array.isArray(rawList) && rawList.length > 0) {
    console.warn(`[LxMusicSdk] TX search: all ${rawList.length} items filtered out, sample:`, JSON.stringify(rawList[0]).slice(0, 300));
  }
  const total = getTxSearchTotal(data, list.length, limit);
  return {
    list,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'tx',
  };
}

export async function searchTx(str: string, page = 1, limit = 50): Promise<LxSearchResult> {
  try {
    const desktopBody = asRawRecord(await requestTxSearchDesktop(str, page, limit));
    const desktopReq = asRawRecord(desktopBody?.req);
    const desktopData = desktopReq?.data;
    const desktopOk = desktopBody?.code === 0 && desktopReq?.code === 0;
    const desktopRaw = desktopOk ? pickTxSearchRawList(desktopData) : [];
    if (desktopRaw.length > 0) {
      return txBuildSearchResult(desktopData, desktopRaw, limit);
    }
    console.warn('[LxMusicSdk] TX search: Desktop 接口失败/为空', {
      code: desktopBody?.code, reqCode: desktopReq?.code,
    });
  } catch (e: unknown) {
    console.warn('[LxMusicSdk] TX search: Desktop 接口异常', pluginErrorText(e));
  }

  try {
    const mobileBody = asRawRecord(await requestTxSearch(str, page, limit));
    const mobileReq = asRawRecord(mobileBody?.req);
    const mobileReqData = asRawRecord(mobileReq?.data);
    const mobileBodyData = asRawRecord(mobileReqData?.body);
    const reqCode = mobileReq?.code;
    const mobileOk = mobileBody?.code === 0 && reqCode === 0;
    const mobileRaw = mobileOk ? pickTxSearchRawList(mobileReq?.data) : [];
    if (mobileRaw.length > 0) {
      return txBuildSearchResult(mobileReq?.data, mobileRaw, limit);
    }
    console.warn('[LxMusicSdk] TX search: Mobile 接口失败/为空', {
      code: mobileBody?.code, reqCode,
      bodyKeys: mobileBodyData ? Object.keys(mobileBodyData) : null,
      nested: describeTxSearchBody(mobileReqData?.body),
    });
  } catch (e: unknown) {
    console.warn('[LxMusicSdk] TX search: Mobile 接口异常', pluginErrorText(e));
  }

  console.warn('[LxMusicSdk] TX search: Desktop/Mobile 均失败，走经典 Web 兜底接口');
  return txSearchWebFallback(str, page, limit);
}

export async function txSearchAlbumsRawBuiltin(
  keyword: string,
  page = 1,
  limit = 30,
): Promise<Array<Record<string, unknown>>> {
  const requestData = {
    comm: {
      _channelid: '0',
      _os_version: '6.2.9200-2',
      ct: '19',
      cv: '2151',
      guid: randomTxDeviceGuid(),
      patch: '118',
      psrf_access_token_expiresAt: 0,
      psrf_qqaccess_token: '',
      psrf_qqopenid: '',
      psrf_qqunionid: '',
      tmeAppID: 'qqmusic',
      tmeLoginType: 0,
      uin: '0',
      wid: randomTxDeviceWid(),
    },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        grp: 1,
        num_per_page: limit,
        page_num: page,
        query: keyword,
        remoteplace: 'txt.newclient.top',
        search_type: 2,
        searchid: `${randomTxDeviceGuid()}${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`,
      },
    },
  };
  const sign = await zzcSign(JSON.stringify(requestData));
  const resp = await httpPostJson(
    `https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`,
    JSON.stringify(requestData),
    {
      'User-Agent': 'QQMusic 14090508(android 12)',
      'Content-Type': 'application/json',
      'Referer': 'https://y.qq.com/',
    },
  );
  const respRecord = asRawRecord(resp);
  const req = asRawRecord(respRecord?.req);
  const reqData = asRawRecord(req?.data);
  const body = asRawRecord(reqData?.body);
  const album = asRawRecord(body?.album);
  const list = album?.list;
  return Array.isArray(list) ? list : [];
}

export async function txBatchTrackIntervalBuiltin(
  songIds: Array<string | number>,
): Promise<Map<string, number>> {
  const durationMap = new Map<string, number>();
  const CHUNK_SIZE = 50;
  for (let i = 0; i < songIds.length; i += CHUNK_SIZE) {
    const chunk = songIds.slice(i, i + CHUNK_SIZE);
    const requestData = {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        module: 'music.trackInfo.UniformRuleCtrl',
        method: 'CgiGetTrackInfo',
        param: { types: chunk.map(() => 1), ids: chunk.map(id => Number(id)), ctx: 0 },
      },
    };
    try {
      const resp = await httpPostJson(
        'https://u.y.qq.com/cgi-bin/musicu.fcg',
        JSON.stringify(requestData),
        {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.0.0 Safari/537.36',
          'Content-Type': 'application/json',
          'Referer': 'https://y.qq.com/',
          'Cookie': 'uin=',
        },
      );
      const respRecord = asRawRecord(resp);
      const req = asRawRecord(respRecord?.req);
      const reqData = asRawRecord(req?.data);
      const tracks = reqData?.tracks;
      if (Array.isArray(tracks)) {
        for (const trackValue of tracks) {
          const track = asRawRecord(trackValue);
          const interval = Number(track?.interval);
          if (track?.id && interval > 0) durationMap.set(String(track.id), interval);
        }
      }
    } catch { /* 单批失败不影响其余批次 */ }
  }
  return durationMap;
}

// ==================== LX 歌单搜索 Web 兜底（TX） ====================

export async function txSheetSearchDesktopFallback(keyword: string, page = 1, limit = 30): Promise<unknown[]> {
  const body = {
    comm: { ct: 19, cv: 1859, uin: '0' },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        search_type: 3,
        query: keyword,
        page_num: page,
        num_per_page: limit,
      },
    },
  };
  const data = await httpPostJson(
    'https://u.y.qq.com/cgi-bin/musicu.fcg',
    JSON.stringify(body),
    {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      'Content-Type': 'application/json',
      Referer: 'https://y.qq.com/',
    },
  );
  const dataRecord = asRawRecord(data);
  const req = asRawRecord(dataRecord?.req);
  const reqData = asRawRecord(req?.data);
  const bodyRecord = asRawRecord(reqData?.body);
  const songlist = asRawRecord(bodyRecord?.songlist);
  const list = songlist?.list;
  if (!Array.isArray(list) || list.length === 0) {
    console.warn('[LxMusicSdk] TX 歌单 Desktop 兜底无结果');
    throw new Error('TX sheet desktop fallback: 无有效歌单');
  }
  return list;
}