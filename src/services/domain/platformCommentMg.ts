import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord } from './pluginRawData';

function mapMgComment(raw: unknown): PlatformComment {
  const record = asRawRecord(raw) ?? {};
  const author = asRawRecord(record.author);
  const normalizeAvatar = (avatar: unknown): string | undefined => {
    if (typeof avatar !== 'string') return undefined;
    return avatar.startsWith('//') ? `http:${avatar}` : avatar;
  };
  const createTime = record.createTime;
  const replies = Array.isArray(record.replyCommentList) ? record.replyCommentList : [];
  return {
    id: commentString(record.commentId),
    nickName: String(author?.name || ''),
    avatar: normalizeAvatar(author?.avatar),
    comment: String(record.body || ''),
    like: typeof record.praiseCount === 'number' ? record.praiseCount : undefined,
    createAt: createTime ? new Date(String(createTime)).getTime() : null,
    replies: replies.map(mapMgComment),
  };
}

export async function fetchMgComments(songId: string, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const data = await httpJson(
    'GET',
    `https://music.migu.cn/v3/api/comment/listComments?targetId=${encodeURIComponent(songId)}&pageSize=${PAGE_SIZE}&pageNo=${page}`,
    {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/86.0.4195.1 Safari/537.36',
      Referer: 'https://music.migu.cn',
    },
  );
  const dataRecord = asRawRecord(data);
  if (!dataRecord || dataRecord.returnCode !== '000000') return empty;

  const payload = asRawRecord(dataRecord.data);
  const items: unknown[] = payload && Array.isArray(payload.items) ? payload.items : [];
  const total = Number(payload?.itemTotal || 0);
  return {
    isEnd: page * PAGE_SIZE >= total || items.length === 0,
    data: items.map(mapMgComment),
  };
}
