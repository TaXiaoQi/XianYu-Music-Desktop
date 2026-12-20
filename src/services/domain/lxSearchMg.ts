import { formatSingerName } from '../../utils/musicFormat';
import { hostMiguSign } from '../tauri/hostCryptoApi';
import {
  formatPlayTime,
  httpGetJson,
  sizeFormate,
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { asRawRecord } from './pluginRawData';


// ==================== MG (咪咕) Search ====================

export async function mgCreateSignature(time: string, str: string): Promise<{ sign: string; deviceId: string }> {
  return hostMiguSign(str, time);
}

function mgFilterData(rawData: unknown): LxSearchResultItem[] {
  const list: LxSearchResultItem[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(rawData)) return list;
  for (const groupValue of rawData) {
    const group = Array.isArray(groupValue) ? groupValue : [];
    for (const dataValue of group) {
      const data = asRawRecord(dataValue);
      if (!data) continue;
      const songId = typeof data.songId === 'string' || typeof data.songId === 'number'
        ? String(data.songId)
        : '';
      const copyrightId = typeof data.copyrightId === 'string' ? data.copyrightId : '';
      if (!songId || !copyrightId || ids.has(copyrightId)) continue;
      ids.add(copyrightId);
      const types: LxSearchResultItem['types'] = [];
      const _types: LxSearchResultItem['_types'] = {};
      const audioFormats = Array.isArray(data.audioFormats) ? data.audioFormats : [];
      for (const typeValue of audioFormats) {
        const type = asRawRecord(typeValue);
        if (!type) continue;
        let size: string | null;
        const formatType = typeof type.formatType === 'string' ? type.formatType : '';
        switch (formatType) {
          case 'PQ':
            size = sizeFormate(Number(type.asize ?? type.isize));
            types.push({ type: '128k', size });
            _types['128k'] = { size };
            break;
          case 'HQ':
            size = sizeFormate(Number(type.asize ?? type.isize));
            types.push({ type: '320k', size });
            _types['320k'] = { size };
            break;
          case 'SQ':
            size = sizeFormate(Number(type.asize ?? type.isize));
            types.push({ type: 'flac', size });
            _types.flac = { size };
            break;
          case 'ZQ24':
            size = sizeFormate(Number(type.asize ?? type.isize));
            types.push({ type: 'flac24bit', size });
            _types.flac24bit = { size };
            break;
        }
      }
      const imgText = [data.img3, data.img2, data.img1].find((v): v is string => typeof v === 'string' && v !== '');
      let img: string | null = imgText ?? null;
      if (img && !/https?:/.test(img)) img = 'http://d.musicapp.migu.cn' + img;
      const singerList = Array.isArray(data.singerList)
        ? data.singerList
        : (typeof data.singerList === 'string' ? data.singerList : null);
      list.push({
        singer: formatSingerName(singerList),
        name: typeof data.name === 'string' ? data.name : '',
        albumName: typeof data.album === 'string' ? data.album : '',
        albumId: typeof data.albumId === 'string' || typeof data.albumId === 'number' ? data.albumId : '',
        songmid: songId,
        copyrightId,
        source: 'mg',
        interval: formatPlayTime(Number(data.duration) || 0),
        img,
        lrcUrl: typeof data.lrcUrl === 'string' ? data.lrcUrl : undefined,
        mrcUrl: typeof data.mrcurl === 'string' ? data.mrcurl : undefined,
        trcUrl: typeof data.trcUrl === 'string' ? data.trcUrl : undefined,
        types,
        _types,
      });
    }
  }
  return list;
}

export async function searchMg(str: string, page = 1, limit = 20, retryNum = 0): Promise<LxSearchResult> {
  if (++retryNum > 3) throw new Error('MG search: try max num');
  const time = Date.now().toString();
  const signData = await mgCreateSignature(time, str);
  const url = `https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A0%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0&sid=USS`;
  const result = asRawRecord(await httpGetJson(url, {
    uiVersion: 'A_music_3.6.1',
    deviceId: signData.deviceId,
    timestamp: time,
    sign: signData.sign,
    channel: '0146921',
    'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
  }));
  if (!result || result.code !== '000000') throw new Error(result ? String(result.info) : 'MG搜索失败');
  const songResultData = asRawRecord(result.songResultData) ?? { resultList: [], totalCount: 0 };
  const list = mgFilterData(songResultData.resultList);
  if (list == null) return searchMg(str, page, limit, retryNum);
  const total = parseInt(String(songResultData.totalCount ?? ''));
  return {
    list,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'mg',
  };
}