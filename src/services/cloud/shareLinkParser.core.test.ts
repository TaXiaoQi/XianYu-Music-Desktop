// shareLinkParser「Core 优先、TS 正则表 fallback」两路径测试。
// mock @tauri-apps/api/core 的 invoke，分别模拟：
// - Core 可用（cloud/parser.parse_share_url 行为镜像）
// - Core 不可用（invoke 拒绝，模拟低版本宿主/调用失败）
// 断言 parseShareLink 全 provider 矩阵两路径结果一致（Core provider_id 与
// TS providerId 恒等映射核对），且 Core 明确 null / 未知 provider 时回退 TS。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { parseShareLink, parseUrlToProvider } from './shareLinkParser';

// ===== Core cloud/parser.rs 行为镜像（11 盘）=====
// 每条输入返回 [providerId, shareId, passcode]，null = Core 未识别。
// 与 Core 测试用例同源（cloud/parser.rs #[cfg(test)] 逐盘形态）。
function coreParse(url: string): [string, string, string | null] | null {
  const u = url.trim();
  let m: RegExpExecArray | null;
  if ((m = /pan\.baidu\.com\/(?:s\/1|#\/s\/1|\?surl=|share\/init\?surl=)([A-Za-z0-9_-]+)/.exec(u))) {
    return ['baidu', m[1] as string, queryParam(u, 'pwd')];
  }
  if ((m = /(?:alipan|aliyundrive)\.com\/(?:s|#\/s)\/([A-Za-z0-9]+)/.exec(u))) {
    return ['aliyun', m[1] as string, queryParam(u, 'pwd')];
  }
  if ((m = /pan\.quark\.cn\/s\/([A-Za-z0-9]+)/.exec(u))) {
    return ['quark', m[1] as string, trailingPwd(u) ?? queryParam(u, 'pwd')];
  }
  if ((m = /drive\.uc\.cn\/s\/([A-Za-z0-9]+)/.exec(u))) {
    return ['uc', m[1] as string, trailingPwd(u) ?? queryParam(u, 'pwd')];
  }
  if ((m = /cloud\.189\.cn\/(?:t|web\/share)\/([A-Za-z0-9]+)|cloud\.189\.cn\/web\/share\?code=([A-Za-z0-9]+)/.exec(u))) {
    return ['ecloud189', (m[1] ?? m[2]) as string, queryParam(u, 'accessCode')];
  }
  if ((m = /yun\.139\.com\/shareweb\/#\/w\/i\/([A-Za-z0-9]+)/.exec(u))) {
    return ['mobile139', m[1] as string, queryParam(u, 'pwd')];
  }
  if ((m = /pan\.xunlei\.com\/s\/([A-Za-z0-9]+)/.exec(u))) {
    return ['thunder', m[1] as string, trailingPwd(u)];
  }
  if ((m = /[A-Za-z0-9]+\.share\.123pan\.cn\/123pan\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)|(?:123pan|123684|123865|123912|123685)\.(?:com|cn)\/s\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)/.exec(u))) {
    return ['pan123', (m[1] ?? m[2]) as string, queryParam(u, 'pwd')];
  }
  if ((m = /mypikpak\.com\/s\/([A-Za-z0-9]+)/.exec(u))) {
    return ['pikpak', m[1] as string, trailingPwd(u)];
  }
  if ((m = /lanzou[a-z]?\.com\/(?:s\/|#(?:\/s\/))([A-Za-z0-9]+)|lanz(?:n|vf|pv|ou?i|ou?u|ou?x|ou?e)\.(?:com|net|org)\/(?:s\/|#(?:\/s\/))([A-Za-z0-9]+)/.exec(u))) {
    return ['lanzou', (m[1] ?? m[2]) as string, queryParam(u, 'pwd')];
  }
  if ((m = /share\.weiyun\.com\/([A-Za-z0-9]+)/.exec(u))) {
    return ['weiyun', m[1] as string, queryParam(u, 'pwd')];
  }
  return null;
}

function queryParam(url: string, key: string): string | null {
  const idx = url.indexOf('?');
  if (idx < 0) return null;
  for (const seg of url.substring(idx + 1).split(/[#&]/)) {
    const kv = seg.split('=');
    if (kv.length === 2 && kv[0] === key && kv[1] !== '') return kv[1] as string;
  }
  return null;
}
function trailingPwd(url: string): string | null {
  const hashIdx = url.indexOf('#');
  if (hashIdx < 0) return null;
  const tail = url.substring(hashIdx + 1).trim();
  if (tail === '' || tail.includes('/')) return null;
  if (tail.startsWith('访问码:') || tail.startsWith('pwd=')) {
    return tail.split(':').pop()?.split('=').pop() ?? null;
  }
  return tail;
}

function installCoreAvailableMock(): void {
  invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'parse_share_link') {
      const hit = coreParse(args.url as string);
      if (!hit) return Promise.resolve(null);
      return Promise.resolve({
        providerId: hit[0], shareId: hit[1], passcode: hit[2], url: (args.url as string).trim(),
      });
    }
    return Promise.reject(new Error(`unexpected command: ${cmd}`));
  });
}
function installCoreUnavailableMock(): void {
  invokeMock.mockImplementation(() => Promise.reject(new Error('host unavailable')));
}

// 全 provider 矩阵（11 盘 + 变体 + 提取码各形态）
const MATRIX: Array<[string]> = [
  ['https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=x9zk'],
  ['https://pan.baidu.com/share/init?surl=AbCdEfGhIjK'],
  ['https://www.alipan.com/s/AbCdEfG123?pwd=8888'],
  ['https://www.aliyundrive.com/s/AbCdEfG123'],
  ['https://pan.quark.cn/s/AbCdEfGh#访问码: m8tp'],
  ['https://drive.uc.cn/s/AbCdEfGh'],
  ['https://cloud.189.cn/t/AbCdEfGh?accessCode=zxcv'],
  ['https://cloud.189.cn/web/share?code=AbCdEfGh'],
  ['https://yun.139.com/shareweb/#/w/i/AbCdEfGh?pwd=1234'],
  ['https://pan.xunlei.com/s/AbCdEfGh#访问码: m8tp'],
  ['https://xyz.share.123pan.cn/123pan/a-b-c?pwd=6666'],
  ['https://www.123pan.com/s/AbCd-EfGh'],
  ['https://mypikpak.com/s/AbCdEfGh#访问码: m8tp'],
  ['https://lanzoui.com/s/AbCdEfGh?pwd=qwe1'],
  ['https://share.weiyun.com/kQwErb123?pwd=x9zk'],
];

beforeEach(() => {
  invokeMock.mockReset();
});

describe('parseShareLink：Core 可用 / 不可用两路径等价', () => {
  it('Core 不可用：全部走 TS 正则表', async () => {
    installCoreUnavailableMock();
    for (const [url] of MATRIX) {
      const r = await parseShareLink(url);
      expect(r).toEqual(parseUrlToProvider(url));
    }
    expect(await parseShareLink('https://example.com/none')).toBeNull();
    expect(await parseShareLink('')).toBeNull();
  });

  it('Core 可用：全 provider 矩阵与 TS 路径结果逐字段一致', async () => {
    installCoreAvailableMock();
    for (const [url] of MATRIX) {
      const viaCore = await parseShareLink(url);
      expect(viaCore).toEqual(parseUrlToProvider(url));
    }
    // 确认确实走了 Core IPC
    expect(invokeMock).toHaveBeenCalledWith('parse_share_link', { url: MATRIX[0][0] });
  });

  it('Core 未识别：回退 TS 正则表', async () => {
    installCoreAvailableMock();
    expect(await parseShareLink('https://example.com/none')).toBeNull();
    // TS 独有形态（Core 镜像未覆盖的变体）：仍能被 TS 表兜住
    expect(await parseShareLink('https://pan.baidu.com/#/s/1AbCdEfGhIjK'))
      .toEqual(parseUrlToProvider('https://pan.baidu.com/#/s/1AbCdEfGhIjK'));
  });

  it('Core 返回白名单外 providerId：丢弃并回退 TS', async () => {
    invokeMock.mockImplementation(() => Promise.resolve({
      providerId: 'future_pan', shareId: 'x', passcode: null, url: 'https://x.example/s/x',
    }));
    // TS 表同样不认识 → null（不会把未知盘透传给 provider 层）
    expect(await parseShareLink('https://x.example/s/x')).toBeNull();
  });
});
