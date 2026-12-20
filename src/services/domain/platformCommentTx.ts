import { httpJson, PAGE_SIZE, commentString } from './platformCommentShared';
import type { PlatformComment, PlatformCommentResult } from './platformCommentShared';
import { asRawRecord, type PluginRawItem } from './pluginRawData';

function mapTxComment(raw: unknown): PlatformComment {
  const record = asRawRecord(raw) ?? {};
  const subComments = Array.isArray(record.SubComments) ? record.SubComments : [];
  const pubTime = record.PubTime;
  return {
    id: commentString(record.CmId),
    nickName: String(record.Nick || ''),
    avatar: typeof record.Avatar === 'string' ? record.Avatar : undefined,
    comment: String(record.Content || ''),
    like: typeof record.PraiseNum === 'number' ? record.PraiseNum : 0,
    createAt: pubTime ? parseInt(`${String(pubTime)}000`, 10) : null,
    replies: subComments.map((c) => {
      const reply = asRawRecord(c) ?? {};
      const replyTime = reply.PubTime;
      return {
        id: commentString(reply.CmId),
        nickName: String(reply.Nick || ''),
        avatar: typeof reply.Avatar === 'string' ? reply.Avatar : '',
        comment: String(reply.Content || ''),
        like: typeof reply.PraiseNum === 'number' ? reply.PraiseNum : 0,
        createAt: replyTime ? parseInt(`${String(replyTime)}000`, 10) : null,
      };
    }),
  };
}

async function resolveTxSongId(mediaItem: PluginRawItem | null): Promise<string | null> {
  const rawId = mediaItem?.id;
  const idStr = rawId != null ? String(rawId) : '';
  if (/^\d+$/.test(idStr) && Number(idStr) > 0) return idStr;

  const songmid = mediaItem?.songmid || mediaItem?.mid;
  if (!songmid) return null;

  const body = JSON.stringify({
    comm: { ct: '19', cv: '1859', uin: '0' },
    req: {
      module: 'music.trackInfo.UniformRuleCtrl',
      method: 'CgiGetTrackInfo',
      param: { types: [1], ids: [0], mids: [songmid], ctx: 0 },
    },
  });
  const data = await httpJson('POST', 'https://u.y.qq.com/cgi-bin/musicu.fcg', {
    Referer: 'https://y.qq.com',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Content-Type': 'application/json; charset=utf-8',
  }, body);
  const req = asRawRecord(asRawRecord(data)?.req);
  const reqData = asRawRecord(req?.data);
  const tracks = Array.isArray(reqData?.tracks) ? reqData.tracks : [];
  const trackId = asRawRecord(tracks[0])?.id;
  return trackId != null ? String(trackId) : null;
}

export async function fetchTxComments(mediaItem: PluginRawItem | null, page: number): Promise<PlatformCommentResult> {
  const empty = { isEnd: true, data: [] };
  const songId = await resolveTxSongId(mediaItem);
  if (!songId) return empty;

  const body = JSON.stringify({
    comm: {
      cv: 4747474,
      ct: 24,
      format: 'json',
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 1,
      uin: 0,
    },
    req: {
      module: 'music.globalComment.CommentRead',
      method: 'GetHotCommentList',
      param: {
        BizType: 1,
        BizId: songId,
        LastCommentSeqNo: '',
        PageSize: PAGE_SIZE,
        PageNum: page - 1,
        HotType: 1,
        WithAirborne: 0,
        PicEnable: 1,
      },
    },
  });
  const data = await httpJson('POST', 'https://u.y.qq.com/cgi-bin/musicu.fcg', {
    accept: 'application/json',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    referer: 'https://y.qq.com/',
    origin: 'https://y.qq.com',
    'content-type': 'application/json; charset=utf-8',
  }, body);

  const dataRecord = asRawRecord(data);
  const req = asRawRecord(dataRecord?.req);
  if (!dataRecord || dataRecord.code !== 0 || !req || req.code !== 0) return empty;

  const reqData = asRawRecord(req.data);
  const commentListRaw = asRawRecord(reqData?.CommentList)?.Comments;
  const commentList = Array.isArray(commentListRaw) ? commentListRaw : [];
  return {
    isEnd: commentList.length < PAGE_SIZE,
    data: commentList.map(mapTxComment),
  };
}
