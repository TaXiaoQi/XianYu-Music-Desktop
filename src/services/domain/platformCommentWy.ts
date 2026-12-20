import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord } from './pluginRawData';

function mapWyReply(reply: unknown): PlatformComment {
  const record = asRawRecord(reply) ?? {};
  const user = asRawRecord(record.user);
  return {
    id: commentString(record.beRepliedCommentId),
    nickName: String(user?.nickname || ''),
    avatar: typeof user?.avatarUrl === 'string' ? user.avatarUrl : undefined,
    comment: String(record.content || ''),
    like: null,
    createAt: null,
    location: typeof asRawRecord(record.ipLocation)?.location === 'string'
      ? asRawRecord(record.ipLocation)?.location as string
      : undefined,
  };
}

function mapWyComment(raw: unknown): PlatformComment {
  const record = asRawRecord(raw) ?? {};
  const user = asRawRecord(record.user);
  const repliesRaw = record.beReplied;
  const likedCount = record.likedCount;
  const time = record.time;
  return {
    id: commentString(record.commentId),
    nickName: String(user?.nickname || ''),
    avatar: typeof user?.avatarUrl === 'string' ? user.avatarUrl : undefined,
    comment: String(record.content || ''),
    like: typeof likedCount === 'number' ? likedCount : (likedCount == null ? 0 : Number(likedCount) || 0),
    createAt: typeof time === 'number' || typeof time === 'string' ? time : null,
    location: typeof asRawRecord(record.ipLocation)?.location === 'string'
      ? asRawRecord(record.ipLocation)?.location as string
      : undefined,
    replies: (Array.isArray(repliesRaw) ? repliesRaw : []).map(mapWyReply),
  };
}

export async function fetchWyComments(songId: string, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const rid = `R_SO_4_${songId}`;
  const offset = (page - 1) * PAGE_SIZE;
  const data = await httpJson(
    'GET',
    `https://music.163.com/api/v1/resource/comments/${rid}?rid=${rid}&limit=${PAGE_SIZE}&offset=${offset}`,
    {
      Referer: 'https://music.163.com/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
  );
  const dataRecord = asRawRecord(data);
  if (!dataRecord || dataRecord.code !== 200) return empty;

  const rawComments: unknown[] = Array.isArray(dataRecord.comments) ? dataRecord.comments : [];
  let merged: unknown[];
  const hotComments = Array.isArray(dataRecord.hotComments) ? dataRecord.hotComments : [];
  if (page === 1 && hotComments.length > 0) {
    const seen = new Set<string>();
    merged = [...hotComments, ...rawComments].filter((c) => {
      const key = String(asRawRecord(c)?.commentId ?? '');
      if (key && seen.has(key)) return false;
      if (key) seen.add(key);
      return true;
    });
  } else {
    merged = rawComments;
  }

  return {
    isEnd: dataRecord.more !== true,
    data: merged.map(mapWyComment),
  };
}
