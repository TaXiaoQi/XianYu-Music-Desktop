import { describe, expect, it } from 'vitest';
import {
  FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS,
  FEEDBACK_MAX_VIDEO_BYTES,
  feedbackAttachmentsPayloadChars,
  isVideoUrl,
} from './feedbackAttachments';

describe('feedbackAttachments', () => {
  it('识别 data-url 与 .mp4 视频附件，忽略 query 参数', () => {
    expect(isVideoUrl('data:video/mp4;base64,AAAA')).toBe(true);
    expect(isVideoUrl('https://example.com/uploads/a.MP4?token=1')).toBe(true);
    expect(isVideoUrl('https://example.com/uploads/a.gif')).toBe(false);
    expect(isVideoUrl('data:image/gif;base64,R0lGODlh')).toBe(false);
  });

  it('按编码后的 data-url 长度累计附件载荷', () => {
    const a = 'data:image/jpeg;base64,AAAA';
    const b = 'data:image/png;base64,BBBBBB';
    expect(feedbackAttachmentsPayloadChars([])).toBe(0);
    expect(feedbackAttachmentsPayloadChars([a, b])).toBe(a.length + b.length);
  });

  it('单个最大视频的 base64 载荷仍在总预算内', () => {
    const prefix = 'data:video/mp4;base64,';
    const encodedChars = prefix.length + Math.ceil((FEEDBACK_MAX_VIDEO_BYTES / 3) * 4);
    expect(encodedChars).toBeLessThanOrEqual(FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS);
  });

  it('两个最大视频会超过总预算，阻止提交到 32MB 上限的服务端', () => {
    const prefix = 'data:video/mp4;base64,';
    const oneVideoChars = prefix.length + Math.ceil((FEEDBACK_MAX_VIDEO_BYTES / 3) * 4);
    expect(oneVideoChars * 2).toBeGreaterThan(FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS);
  });
});
