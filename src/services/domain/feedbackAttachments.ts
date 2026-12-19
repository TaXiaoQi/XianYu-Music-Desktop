// 反馈附件共享逻辑（SettingsFeedback / BanDialog 共用）：
// 图片压缩为 JPG；GIF / MP4 原样透传（服务端按内容 magic 分流落盘，
// 重编码会杀掉 GIF 动画、破坏 MP4 封装），上限与两端服务端同口径。

export const FEEDBACK_MAX_ATTACHMENTS = 6;
export const FEEDBACK_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const FEEDBACK_MAX_VIDEO_BYTES = 16 * 1024 * 1024;

// 服务端 submit_feedback 请求体上限 32MB（附件 base64 + 日志 + 元数据）。
// 附件编码后总量封顶 26MB，预留日志/元数据余量；单个 16MB 视频编码后约 21.3MB 仍可附带。
export const FEEDBACK_MAX_TOTAL_ATTACHMENT_CHARS = 26 * 1024 * 1024;
// 提交前最终兜底：附件 + 日志 UTF-8 估算值不超过 30MB，避免打到服务端上限后 body 被丢弃。
export const FEEDBACK_MAX_REQUEST_ESTIMATED_BYTES = 30 * 1024 * 1024;
export const FEEDBACK_ATTACHMENTS_TOO_LARGE_MESSAGE = '附件总大小超出提交上限，请减少或压缩后再试';
export const FEEDBACK_PAYLOAD_TOO_LARGE_MESSAGE = '附件与日志总大小超出提交上限，请减少附件后重试';

/** 已选附件（data-url）编码后的总字符数：base64 为纯 ASCII，近似等于 JSON body 中的字节数 */
export const feedbackAttachmentsPayloadChars = (attachments: readonly string[]): number =>
  attachments.reduce((total, url) => total + url.length, 0);

/** 视频附件按前缀/扩展名识别（服务端存盘为 .mp4，用户端回显也可能是 data-url） */
export const isVideoUrl = (url: string): boolean =>
  url.startsWith('data:video/') ||
  (url.split('?')[0] || '').toLowerCase().endsWith('.mp4');

const readAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });

const compressImageToDataUrl = (file: File, maxWidth = 1600, quality = 0.82): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          let width = img.width;
          let height = img.height;
          if (width > maxWidth) {
            height = Math.round(height * (maxWidth / width));
            width = maxWidth;
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas 上下文不可用'));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          canvas.width = 0;
          canvas.height = 0;
          resolve(dataUrl);
        } catch (error) {
          // toDataURL 等同步异常必须转成 reject，否则 Promise 永久 pending，
          // 调用方 compressingImage 会卡死并一直禁用添加/提交。
          reject(error instanceof Error ? error : new Error('图片处理失败'));
        } finally {
          img.onload = null;
          img.onerror = null;
          img.src = '';
        }
      };
      img.onerror = () => {
        img.onload = null;
        img.onerror = null;
        reject(new Error('图片加载失败'));
      };
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
};

const isMp4File = (file: File) =>
  file.type === 'video/mp4' || file.name.toLowerCase().endsWith('.mp4');

const isGifFile = (file: File) =>
  file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif');

const MP4_BRANDS = new Set(['isom', 'mp42', 'avc1', 'mp41', 'dash']);

/** MP4 魔数校验：ftyp + brand，与服务端 is_mp4 判定同口径，避免伪装文件被静默丢弃 */
export const hasMp4Magic = async (file: Blob): Promise<boolean> => {
  if (file.size < 16) return false;
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (head.length < 12) return false;
  const magic = String.fromCharCode(head[4], head[5], head[6], head[7]);
  const brand = String.fromCharCode(head[8], head[9], head[10], head[11]);
  return magic === 'ftyp' && MP4_BRANDS.has(brand);
};

/**
 * 单个附件 → data-url：
 * - MP4 视频：原样透传，校验大小与 ftyp/brand 魔数（与服务端 is_mp4 同口径）
 * - GIF 动图：原样透传，base64 头 R0lGOD（GIF8）防止扩展名伪装
 * - 其余图片：压缩为最长边 1600 的 JPG
 * 失败抛错，由调用方决定按文件跳过还是整批中止
 */
export async function fileToFeedbackDataUrl(file: File): Promise<string> {
  if (isMp4File(file)) {
    if (file.size > FEEDBACK_MAX_VIDEO_BYTES) {
      throw new Error('视频超过 16MB，请压缩后再试');
    }
    if (!(await hasMp4Magic(file))) {
      throw new Error('请选择有效的 MP4 视频');
    }
    const raw = await readAsDataUrl(file);
    return `data:video/mp4;base64,${raw.split(',')[1] ?? ''}`;
  }
  if (isGifFile(file)) {
    if (file.size > FEEDBACK_MAX_IMAGE_BYTES) {
      throw new Error(`GIF ${file.name} 超过 8MB，已跳过`);
    }
    const raw = await readAsDataUrl(file);
    const payload = raw.split(',')[1] ?? '';
    if (!payload.startsWith('R0lGOD')) {
      throw new Error('请选择 GIF 动图');
    }
    return `data:image/gif;base64,${payload}`;
  }
  if (file.size > FEEDBACK_MAX_IMAGE_BYTES) {
    throw new Error(`图片 ${file.name} 超过 8MB，已跳过`);
  }
  return compressImageToDataUrl(file);
}
