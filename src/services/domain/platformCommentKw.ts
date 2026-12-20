import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord } from './pluginRawData';

export async function fetchKwComments(songId: string, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const start = (page - 1) * PAGE_SIZE;
  const data = await httpJson(
    'GET',
    `http://ncomment.kuwo.cn/com.s?f=web&type=get_comment&aapiver=1&prod=kwplayer_ar_10.5.2.0&digest=15&sid=${encodeURIComponent(songId)}&start=${start}&msgflag=1&count=${PAGE_SIZE}&newver=3&uid=0`,
    { 'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 9;)' },
  );
  const dataRecord = asRawRecord(data);
  if (!dataRecord || dataRecord.code !== '200') return empty;

  const rawComments: unknown[] = Array.isArray(dataRecord.comments) ? dataRecord.comments : [];
  const total = Number(dataRecord.comments_counts || 0);
  const mapKwComment = (value: unknown): PlatformComment => {
    const c = asRawRecord(value) ?? {};
    const children = Array.isArray(c.child_comments) ? c.child_comments : [];
    const time = c.time;
    return {
      id: commentString(c.id),
      nickName: String(c.u_name || ''),
      avatar: typeof c.u_pic === 'string' ? c.u_pic : undefined,
      comment: String(c.msg || ''),
      like: typeof c.like_num === 'number' ? c.like_num : undefined,
      createAt: time ? Number(time) * 1000 : null,
      replies: children.map(mapKwComment),
    };
  };
  return {
    isEnd: page * PAGE_SIZE >= total || rawComments.length === 0,
    data: rawComments.map(mapKwComment),
  };
}
