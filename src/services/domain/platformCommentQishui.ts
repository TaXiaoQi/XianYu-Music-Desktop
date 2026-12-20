import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord } from './pluginRawData';

const QISHUI_PC_PARAMS = new URLSearchParams({
  aid: '386088',
  app_name: 'luna_pc',
  region: 'cn',
  geo_region: 'cn',
  os_region: 'cn',
  sim_region: '',
  device_id: '100000305367703244',
  cdid: '',
  iid: '',
  version_name: '3.2.1',
  version_code: '30020100',
  channel: 'official',
  build_mode: 'master',
  network_carrier: '',
  ac: 'wifi',
  tz_name: 'Asia/Shanghai',
  resolution: '',
  device_platform: 'windows',
  device_type: 'Windows',
  os_version: 'Windows 11 Home China',
  fp: '100000305367703244',
});

export async function fetchQishuiComments(songId: string, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const params = new URLSearchParams(QISHUI_PC_PARAMS);
  params.set('group_id', songId);
  params.set('cursor', String((page - 1) * PAGE_SIZE));
  params.set('count', String(PAGE_SIZE));
  params.set('group_type', '1');
  params.set('image_strategy', '2');

  const data = await httpJson('GET', `https://api.qishui.com/luna/pc/comments?${params.toString()}`, {
    Accept: '*/*',
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'LunaPC/3.2.1(343009595)',
    'x-luna-background-type': 'foreground',
    'x-luna-is-background-req': '0',
    'x-luna-is-local-user': '0',
  });
  const dataRecord = asRawRecord(data);
  if (!dataRecord || Number(dataRecord.status_code || 0) !== 0) return empty;

  const rawComments: unknown[] = Array.isArray(dataRecord.comments) ? dataRecord.comments : [];
  const comments: PlatformComment[] = rawComments.map((value) => {
    const raw = asRawRecord(value) ?? {};
    const timeCreated = raw.time_created;
    const rawTime = timeCreated ? Number(timeCreated) : 0;
    const createAt = rawTime > 0 && rawTime < 1000000000000 ? rawTime * 1000 : rawTime;
    const user = asRawRecord(raw.user);
    const avatarValue = user?.medium_avatar_url;
    const avatarRecord = asRawRecord(avatarValue);
    const avatarUrls = avatarRecord && Array.isArray(avatarRecord.urls) ? avatarRecord.urls : [];
    const avatarUrl = typeof avatarValue === 'string'
      ? avatarValue
      : (typeof avatarUrls[0] === 'string' ? avatarUrls[0] : (typeof avatarRecord?.uri === 'string' ? avatarRecord.uri : undefined));
    return {
      id: commentString(raw.id),
      nickName: String(user?.nickname || ''),
      avatar: avatarUrl,
      comment: String(raw.content || ''),
      like: typeof raw.count_digged === 'number' ? raw.count_digged : undefined,
      createAt: createAt || null,
      replies: [],
    };
  });
  return {
    isEnd: dataRecord.has_more === false || comments.length < PAGE_SIZE,
    data: comments,
  };
}
