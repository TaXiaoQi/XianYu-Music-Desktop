import { hostKugouRequestKey, hostKugouSign } from '../tauri/hostCryptoApi';
import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord, type PluginRawItem } from './pluginRawData';

function kugouSignature(params: string): Promise<string> {
  return hostKugouSign(params, 'android');
}

async function resolveKgMixsongId(hash: string): Promise<string | null> {
  const body = JSON.stringify({
    area_code: '1',
    show_privilege: 1,
    show_album_info: '1',
    is_publish: '',
    appid: 1005,
    clientver: 11451,
    mid: '1',
    dfid: '-',
    clienttime: Date.now(),
    key: await hostKugouRequestKey(),
    fields: 'album_info,author_name,audio_info,ori_audio_name,base,songname,classification',
    data: [{ hash }],
  });
  const data = await httpJson('POST', 'http://gateway.kugou.com/v3/album_audio/audio', {
    'KG-THash': '13a3164',
    'KG-RC': '1',
    'KG-Fake': '0',
    'KG-RF': '00869891',
    'User-Agent': 'Android712-AndroidPhone-11451-376-0-FeeCacheUpdate-wifi',
    'x-router': 'kmr.service.kugou.com',
    'Content-Type': 'application/json',
  }, body);
  const dataList = asRawRecord(data)?.data;
  const firstGroupRaw = Array.isArray(dataList) ? dataList[0] : null;
  const firstGroup = Array.isArray(firstGroupRaw) ? firstGroupRaw : [];
  const firstEntry = asRawRecord(firstGroup[0]);
  const classifications = firstEntry?.classification;
  const firstClassification = Array.isArray(classifications) ? asRawRecord(classifications[0]) : null;
  return firstClassification?.res_id != null ? String(firstClassification.res_id) : null;
}

export async function fetchKgComments(mediaItem: PluginRawItem | null, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const hash = mediaItem?.hash || mediaItem?.id;
  if (!hash) return empty;

  const mixsongId = await resolveKgMixsongId(String(hash));
  if (!mixsongId) return empty;

  const params = [
    'appid=1005',
    `clienttime=${Date.now()}`,
    'clienttoken=0',
    'clientver=11409',
    'code=fc4be23b4e972707f36b8a828a93ba8a',
    'dfid=0',
    `extdata=${hash}`,
    'kugouid=0',
    'mid=16249512204336365674023395779019',
    `mixsongid=${mixsongId}`,
    `p=${page}`,
    `pagesize=${PAGE_SIZE}`,
    'uuid=0',
    'ver=10',
  ].join('&');
  const signature = await kugouSignature(params);

  const data = await httpJson('GET', `http://m.comment.service.kugou.com/r/v1/rank/newest?${params}&signature=${signature}`, {
    accept: 'application/json',
    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/107.0.0.0 Safari/537.36 Edg/107.0.1418.24',
  });
  const dataRecord = asRawRecord(data);
  if (!dataRecord || !Array.isArray(dataRecord.list)) return empty;

  const comments: PlatformComment[] = dataRecord.list.map((value) => {
    const item = asRawRecord(value) ?? {};
    const like = asRawRecord(item.like);
    const addtime = item.addtime;
    return {
      id: commentString(item.id),
      nickName: String(item.user_name || ''),
      avatar: typeof item.user_pic === 'string' ? item.user_pic : undefined,
      comment: String(item.content || ''),
      like: typeof like?.likenum === 'number' ? like.likenum : 0,
      createAt: addtime ? new Date(String(addtime)).getTime() : null,
      location: typeof item.location === 'string' ? item.location : undefined,
      replies: [],
    };
  });
  return {
    isEnd: comments.length < PAGE_SIZE,
    data: comments,
  };
}
