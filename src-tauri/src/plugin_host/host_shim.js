/**
 * QuickJS 插件宿主胶水层
 *
 * 由 Rust 引擎在每个插件上下文中按顺序执行：
 *   1. 注册原生桥函数（__xyNative*）
 *   2. 本文件（host_shim.js）—— 环境 polyfill + require 体系 + 插件加载器
 *   3. packages_bundle.js —— esbuild 产物，挂载 globalThis.__xyPackages
 *   4. __xyPostSetup() —— axios 代理实例 / Buffer / CryptoJs 全局注入
 *
 * 语义与原前端 pluginSandbox.worker.ts 逐一对齐。
 */

(function () {
  'use strict';

  var G = globalThis;

  // ==================== 结果序列化（供 Rust 侧读取）====================

  function __xySafeStringify(v) {
    if (v === undefined) return 'null';
    try {
      var s = JSON.stringify(v);
      return s === undefined ? 'null' : s;
    } catch (e) {
      return 'null';
    }
  }

  G.__xyOk = function (r) {
    return '{"ok":true,"data":' + __xySafeStringify(r) + '}';
  };

  G.__xyErr = function (e) {
    var msg = e && e.message ? String(e.message) : String(e);
    return '{"ok":false,"error":' + JSON.stringify(msg) + '}';
  };

  // ==================== console ====================

  function joinArgs(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      try {
        if (typeof a === 'object' && a !== null) {
          parts.push(String(JSON.stringify(a)).substring(0, 200));
        } else {
          parts.push(String(a));
        }
      } catch (e) {
        parts.push('[object]');
      }
    }
    return parts.join(' ');
  }

  G.console = {
    log: function () { __xyNativeLog('log', joinArgs(arguments)); },
    warn: function () { __xyNativeLog('warn', joinArgs(arguments)); },
    error: function () { __xyNativeLog('error', joinArgs(arguments)); },
    info: function () { __xyNativeLog('log', joinArgs(arguments)); },
    debug: function () { __xyNativeLog('log', joinArgs(arguments)); },
    // [修复] 部分插件（如 ikun 音源）用 console.group/groupEnd 组织日志，
    // 宿主缺失这些方法时调用会抛 "not a function"，导致整个 musicUrl 解析失败。
    // 提供无害空实现以兜底所有依赖 console group API 的插件。
    group: function () {},
    groupCollapsed: function () {},
    groupEnd: function () {},
  };

  // ==================== timers ====================

  var timers = new Map();
  var timerSeq = 0;
  // 单实例定时器总数上限：防止恶意/异常插件的定时器风暴拖垮单 JS 线程
  var MAX_ACTIVE_TIMERS = 64;

  function runTimerCb(fn, args) {
    try { fn.apply(null, args); } catch (e) { G.console.error(e); }
  }

  function timerSlotAvailable() {
    return timers.size < MAX_ACTIVE_TIMERS;
  }

  G.setTimeout = function (fn, ms) {
    if (typeof fn !== 'function') return 0;
    if (!timerSlotAvailable()) {
      G.console.warn('setTimeout 被拒：活动定时器已达上限 ' + MAX_ACTIVE_TIMERS);
      return 0;
    }
    var id = ++timerSeq;
    var args = Array.prototype.slice.call(arguments, 2);
    timers.set(id, true);
    Promise.resolve(__xyNativeDelay(Number(ms) || 0)).then(function () {
      if (!timers.has(id)) return;
      timers.delete(id);
      runTimerCb(fn, args);
    }, function () { timers.delete(id); });
    return id;
  };

  G.clearTimeout = function (id) { timers.delete(id); };

  G.setInterval = function (fn, ms) {
    if (typeof fn !== 'function') return 0;
    if (!timerSlotAvailable()) {
      G.console.warn('setInterval 被拒：活动定时器已达上限 ' + MAX_ACTIVE_TIMERS);
      return 0;
    }
    var id = ++timerSeq;
    var args = Array.prototype.slice.call(arguments, 2);
    var interval = Number(ms) || 0;
    timers.set(id, true);
    var tick = function () {
      if (!timers.has(id)) return;
      runTimerCb(fn, args);
      Promise.resolve(__xyNativeDelay(interval)).then(tick, function () { timers.delete(id); });
    };
    Promise.resolve(__xyNativeDelay(interval)).then(tick, function () { timers.delete(id); });
    return id;
  };

  G.clearInterval = function (id) { timers.delete(id); };

  if (typeof G.queueMicrotask !== 'function') {
    G.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
  }

  // ==================== UTF-8 / TextEncoder / TextDecoder ====================

  function utf8Encode(str) {
    var s = String(str);
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var code = s.codePointAt(i);
      if (code > 0xffff) i++;
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
      } else if (code < 0x10000) {
        out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      } else {
        out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var code;
      if (b < 0x80) {
        code = b; i += 1;
      } else if (b < 0xe0) {
        code = ((b & 0x1f) << 6) | (bytes[i + 1] & 63); i += 2;
      } else if (b < 0xf0) {
        code = ((b & 0x0f) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63); i += 3;
      } else {
        code = ((b & 0x07) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63); i += 4;
      }
      out += String.fromCodePoint(code);
    }
    return out;
  }

  G.TextEncoder = function TextEncoder() {};
  G.TextEncoder.prototype.encode = function (s) { return utf8Encode(s); };

  // TextDecoder 必须尊重编码标签：酷我等平台的歌词接口返回 GB18030 编码，
  // 插件用 new TextDecoder("gb18030").decode() 解码。纯 JS 无法覆盖全部
  // WHATWG 编码标签，统一桥到原生 encoding_rs（无效序列按浏览器语义输出 U+FFFD）
  G.TextDecoder = function TextDecoder(label) {
    this.__xyEncoding = label == null ? 'utf-8' : String(label);
  };
  G.TextDecoder.prototype.decode = function (buf) {
    var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!u8.length) return '';
    var parts = [];
    var CHUNK = 8192;
    for (var i = 0; i < u8.length; i++) {
      parts.push(String.fromCharCode(u8[i]));
      if (parts.length >= CHUNK) {
        parts = [parts.join('')];
      }
    }
    return __xyNativeDecodeText(G.btoa(parts.join('')), this.__xyEncoding);
  };

  // ==================== packages 访问（packages_bundle.js 执行后可用）====================

  function getPackages() {
    return G.__xyPackages || {};
  }

  function getBuffer() {
    var pkgs = getPackages();
    return (pkgs.buffer && pkgs.buffer.Buffer) || null;
  }

  function getCryptoJs() {
    var pkgs = getPackages();
    return pkgs['crypto-js'] || null;
  }

  // ==================== atob / btoa ====================
  // 必须纯 JS 实现：entities（cheerio 依赖）在 packages_bundle 求值阶段
  // （__xyPackages 挂载前）就调用 atob 解码内置压缩表，此时 Buffer 不可用。

  var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = (function () {
    var t = {};
    for (var i = 0; i < B64_ALPHABET.length; i++) t[B64_ALPHABET.charAt(i)] = i;
    return t;
  })();

  G.btoa = function (s) {
    var str = String(s);
    var out = [];
    for (var i = 0; i < str.length; i += 3) {
      var b1 = str.charCodeAt(i) & 0xff;
      var has2 = i + 1 < str.length;
      var has3 = i + 2 < str.length;
      var b2 = has2 ? str.charCodeAt(i + 1) & 0xff : 0;
      var b3 = has3 ? str.charCodeAt(i + 2) & 0xff : 0;
      out.push(
        B64_ALPHABET.charAt(b1 >> 2),
        B64_ALPHABET.charAt(((b1 & 3) << 4) | (b2 >> 4)),
        has2 ? B64_ALPHABET.charAt(((b2 & 15) << 2) | (b3 >> 6)) : '=',
        has3 ? B64_ALPHABET.charAt(b3 & 63) : '=',
      );
    }
    return out.join('');
  };

  G.atob = function (b64) {
    var s = String(b64).replace(/[\t\n\f\r ]/g, '');
    if (s.length % 4 === 1) throw new Error('atob: 长度非法');
    var codes = [];
    for (var i = 0; i < s.length; i += 4) {
      var c1 = B64_LOOKUP[s.charAt(i)];
      var c2 = B64_LOOKUP[s.charAt(i + 1)];
      if (c1 === undefined || c2 === undefined) throw new Error('atob: 非法字符');
      codes.push((c1 << 2) | (c2 >> 4));
      var c3 = B64_LOOKUP[s.charAt(i + 2)];
      var c4 = B64_LOOKUP[s.charAt(i + 3)];
      if (s.charAt(i + 2) !== '=' && c3 !== undefined) {
        codes.push(((c2 & 15) << 4) | (c3 >> 2));
        if (s.charAt(i + 3) !== '=' && c4 !== undefined) {
          codes.push(((c3 & 3) << 6) | c4);
        }
      }
    }
    var out = '';
    for (var j = 0; j < codes.length; j++) out += String.fromCharCode(codes[j]);
    return out;
  };

  // ==================== Blob / crypto / navigator / performance ====================

  G.Blob = function Blob(parts, options) {
    var chunks = [];
    var total = 0;
    var list = Array.isArray(parts) ? parts : (parts ? [parts] : []);
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var u8;
      if (typeof p === 'string') u8 = utf8Encode(p);
      else if (p instanceof Uint8Array) u8 = p;
      else if (p && p.__xyIsBlob) u8 = p.__xyBytes;
      else u8 = utf8Encode(String(p));
      chunks.push(u8);
      total += u8.length;
    }
    this.size = total;
    this.type = (options && options.type) || '';
    this.__xyBytes = (function () {
      var merged = new Uint8Array(total);
      var off = 0;
      for (var i = 0; i < chunks.length; i++) { merged.set(chunks[i], off); off += chunks[i].length; }
      return merged;
    })();
    this.__xyIsBlob = true;
  };
  G.Blob.prototype.arrayBuffer = function () {
    var ab = new ArrayBuffer(this.__xyBytes.length);
    new Uint8Array(ab).set(this.__xyBytes);
    return Promise.resolve(ab);
  };
  G.Blob.prototype.text = function () {
    return Promise.resolve(utf8Decode(this.__xyBytes));
  };
  G.Blob.prototype.slice = function (start, end) {
    var b = new G.Blob([]);
    b.__xyBytes = this.__xyBytes.subarray(start || 0, end);
    b.size = b.__xyBytes.length;
    b.type = this.type;
    return b;
  };

  function randomBytesU8(n) {
    var B = getBuffer();
    var b64 = __xyNativeRandomBytes(Math.max(0, Math.floor(n)));
    if (!B) {
      // 兜底：Buffer 未就绪时不应发生（packages 先于插件加载）
      throw new Error('crypto: Buffer 未就绪');
    }
    return new Uint8Array(B.from(b64, 'base64'));
  }

  G.crypto = {
    getRandomValues: function (arr) {
      // 原生桥单次上限 64KB：超限时分块填充，避免越界读到 undefined 写 0
      var n = arr.length;
      var off = 0;
      while (off < n) {
        var len = Math.min(65536, n - off);
        var bytes = randomBytesU8(len);
        for (var i = 0; i < len; i++) arr[off + i] = bytes[i];
        off += len;
      }
      return arr;
    },
    randomUUID: function () {
      var bytes = randomBytesU8(16);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = '';
      for (var i = 0; i < 16; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
    },
  };

  G.navigator = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    language: 'zh-CN',
    languages: ['zh-CN', 'zh'],
    platform: 'Win32',
  };

  G.performance = {
    now: function () { return Date.now(); },
  };

  // ==================== URLSearchParams / URL polyfill ====================

  function decodeFormComponent(s) {
    return decodeURIComponent(String(s).replace(/\+/g, ' '));
  }

  function URLSearchParams_init(entries, pairs) {
    if (entries === undefined || entries === null) return;
    if (typeof entries === 'string') {
      var q = entries.charAt(0) === '?' ? entries.slice(1) : entries;
      if (!q) return;
      var parts = q.split('&');
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var eq = parts[i].indexOf('=');
        var k, v;
        if (eq < 0) { k = parts[i]; v = ''; }
        else { k = parts[i].slice(0, eq); v = parts[i].slice(eq + 1); }
        pairs.push([decodeFormComponent(k), decodeFormComponent(v)]);
      }
    } else if (typeof entries.forEach === 'function' && typeof entries.append === 'function') {
      // 另一个 URLSearchParams 实例
      entries.forEach(function (v, k) { pairs.push([k, v]); });
    } else if (typeof entries === 'object') {
      for (var key in entries) {
        if (Object.prototype.hasOwnProperty.call(entries, key)) pairs.push([key, String(entries[key])]);
      }
    } else if (Array.isArray(entries)) {
      for (var j = 0; j < entries.length; j++) {
        var pair = entries[j];
        if (pair && pair.length >= 2) pairs.push([String(pair[0]), String(pair[1])]);
      }
    }
  }

  function URLSearchParams(entries) {
    var pairs = [];
    URLSearchParams_init(entries, pairs);

    function indexOfKey(name) {
      for (var i = 0; i < pairs.length; i++) {
        if (pairs[i][0] === name) return i;
      }
      return -1;
    }

    this.append = function (name, value) { pairs.push([String(name), String(value)]); };
    this.delete = function (name) {
      for (var i = pairs.length - 1; i >= 0; i--) {
        if (pairs[i][0] === String(name)) pairs.splice(i, 1);
      }
    };
    this.get = function (name) {
      var i = indexOfKey(String(name));
      return i < 0 ? null : pairs[i][1];
    };
    this.getAll = function (name) {
      var out = [];
      for (var i = 0; i < pairs.length; i++) {
        if (pairs[i][0] === String(name)) out.push(pairs[i][1]);
      }
      return out;
    };
    this.has = function (name) { return indexOfKey(String(name)) >= 0; };
    this.set = function (name, value) {
      var i = indexOfKey(String(name));
      if (i >= 0) { pairs[i][1] = String(value); return; }
      this.append(name, value);
    };
    this.forEach = function (cb) {
      for (var i = 0; i < pairs.length; i++) cb(pairs[i][1], pairs[i][0], this);
    };
    this.keys = function () {
      var out = [];
      this.forEach(function (v, k) { out.push(k); });
      return out;
    };
    this.values = function () {
      var out = [];
      this.forEach(function (v) { out.push(v); });
      return out;
    };
    this.entries = function () {
      var out = [];
      this.forEach(function (v, k) { out.push([k, v]); });
      return out;
    };
    this.toString = function () {
      var parts = [];
      for (var i = 0; i < pairs.length; i++) {
        parts.push(encodeURIComponent(pairs[i][0]) + '=' + encodeURIComponent(pairs[i][1]));
      }
      return parts.join('&');
    };
  }
  G.URLSearchParams = URLSearchParams;

  var URL_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*:)?(?:\/\/(?:([^@/?#]*)@)?([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/;

  function parseUrlParts(href) {
    var m = URL_PATTERN.exec(href);
    if (!m) return null;
    var protocol = m[1] || '';
    var hasAuthority = href.indexOf('//') === 0 || (protocol && href.slice(protocol.length).indexOf('//') === 0);
    var host = hasAuthority ? (m[3] || '') : '';
    var pathname = m[4] || (hasAuthority ? '/' : '');
    var search = m[5] || '';
    var hash = m[6] || '';
    var hostname = host;
    var port = '';
    var idx = host.lastIndexOf(':');
    if (idx >= 0) {
      var maybePort = host.slice(idx + 1);
      if (/^\d*$/.test(maybePort)) {
        hostname = host.slice(0, idx);
        port = maybePort;
      }
    }
    return {
      protocol: protocol,
      hostname: hostname,
      port: port,
      pathname: pathname.charAt(0) === '/' ? pathname : (hasAuthority && pathname ? '/' + pathname : pathname),
      search: search,
      hash: hash,
    };
  }

  function buildHref(p) {
    var out = '';
    if (p.protocol) out += p.protocol;
    if (p.hostname || p.port) out += '//' + p.hostname + (p.port ? ':' + p.port : '');
    out += p.pathname || (p.hostname ? '/' : '');
    out += p.search || '';
    out += p.hash || '';
    return out;
  }

  function Url(href, base) {
    var raw = String(href);
    if (base !== undefined && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
      var b = new Url(base);
      // 相对路径解析（覆盖插件常用场景：以 basePath 拼接）
      if (raw.charAt(0) === '/') {
        raw = b.protocol + '//' + b.host + raw;
      } else if (raw.charAt(0) === '#') {
        raw = b.protocol + '//' + b.host + b.pathname + b.search + raw;
      } else {
        var dir = b.pathname.slice(0, b.pathname.lastIndexOf('/') + 1);
        raw = b.protocol + '//' + b.host + dir + raw;
      }
    }
    var parts = parseUrlParts(raw);
    if (!parts || !parts.protocol) {
      throw new TypeError('Invalid URL: ' + href);
    }
    this.__parts = parts;
  }

  Object.defineProperties(Url.prototype, {
    href: {
      get: function () { return buildHref(this.__parts); },
      set: function (v) {
        var parts = parseUrlParts(String(v));
        if (!parts || !parts.protocol) throw new TypeError('Invalid URL: ' + v);
        this.__parts = parts;
      },
    },
    protocol: {
      get: function () { return this.__parts.protocol; },
      set: function (v) { this.__parts.protocol = String(v).charAt(0) === ':' ? v : v + ':'; },
    },
    host: {
      get: function () { return this.__parts.hostname + (this.__parts.port ? ':' + this.__parts.port : ''); },
      set: function (v) {
        var m = /^([^:]*)(?::(\d*))?$/.exec(String(v));
        this.__parts.hostname = m ? m[1] : String(v);
        this.__parts.port = m && m[2] ? m[2] : '';
      },
    },
    hostname: {
      get: function () { return this.__parts.hostname; },
      set: function (v) { this.__parts.hostname = String(v); },
    },
    port: {
      get: function () { return this.__parts.port; },
      set: function (v) { this.__parts.port = String(v); },
    },
    pathname: {
      get: function () { return this.__parts.pathname || '/'; },
      set: function (v) { this.__parts.pathname = String(v).charAt(0) === '/' ? v : '/' + v; },
    },
    search: {
      get: function () { return this.__parts.search; },
      set: function (v) {
        var s = String(v);
        this.__parts.search = s && s.charAt(0) === '?' ? s : (s ? '?' + s : '');
      },
    },
    hash: {
      get: function () { return this.__parts.hash; },
      set: function (v) {
        var h = String(v);
        this.__parts.hash = h && h.charAt(0) === '#' ? h : (h ? '#' + h : '');
      },
    },
    origin: {
      get: function () {
        return this.__parts.protocol + '//' + this.host;
      },
    },
  });

  Object.defineProperty(Url.prototype, 'searchParams', {
    get: function () {
      var self = this;
      var sp = new URLSearchParams(this.__parts.search);
      // 同步回写：searchParams 修改后反映到 search
      var origSet = sp.set.bind(sp);
      var origAppend = sp.append.bind(sp);
      var origDelete = sp.delete.bind(sp);
      sp.set = function (k, v) { origSet(k, v); self.__parts.search = sp.toString() ? '?' + sp.toString() : ''; };
      sp.append = function (k, v) { origAppend(k, v); self.__parts.search = '?' + sp.toString(); };
      sp.delete = function (k) { origDelete(k); self.__parts.search = sp.toString() ? '?' + sp.toString() : ''; };
      return sp;
    },
  });

  Url.prototype.toString = function () { return this.href; };
  Url.prototype.toJSON = function () { return this.href; };
  Url.canParse = function (url, base) {
    try { new Url(url, base); return true; } catch (e) { return false; }
  };

  G.URL = Url;

  // ==================== HTTP 请求（fetch / lx.request / axios adapter 共用）====================

  function nativeRequest(method, url, headers, body, timeoutMs, follow, wantBinary) {
    // timeoutMs: 0 = 引擎默认 30s；follow: null/undefined = 引擎默认 10 次重定向，0 = 不跟随
    var t = timeoutMs == null ? 0 : Math.max(0, Number(timeoutMs) || 0);
    var f = follow == null || follow === undefined ? -1 : Math.max(0, Number(follow) || 0);
    return Promise.resolve(__xyNativeHttpRequest(
      String(method || 'GET').toUpperCase(),
      String(url || ''),
      JSON.stringify(headers || {}),
      body == null ? '' : String(body),
      t,
      f,
      !!wantBinary,
    )).then(function (json) {
      var res = JSON.parse(json);
      if (!res || res.error) {
        var err = new Error(res && res.error ? res.error : 'HTTP 请求失败');
        err.__xyNoResponse = true;
        throw err;
      }
      return res;
    });
  }

  function makeHeadersProxy(headers) {
    var map = {};
    var keys = [];
    if (headers && typeof headers === 'object') {
      for (var k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k)) {
          map[k.toLowerCase()] = String(headers[k]);
          keys.push(k.toLowerCase());
        }
      }
    }
    return {
      get: function (name) { return map[String(name).toLowerCase()] || null; },
      has: function (name) { return String(name).toLowerCase() in map; },
      forEach: function (cb) { for (var i = 0; i < keys.length; i++) cb(map[keys[i]], keys[i]); },
      keys: function () { return keys.slice(); },
    };
  }

  function makeResponse(res) {
    var status = res.status || 0;
    var response = {
      ok: status >= 200 && status < 300,
      status: status,
      statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
      url: res.url || '',
      headers: makeHeadersProxy(res.headers),
      redirected: false,
      type: 'basic',
      __xyBodyText: res.body || '',
      __xyBodyBase64: res.bodyBase64 || '',
    };
    response.text = function () { return Promise.resolve(response.__xyBodyText); };
    response.json = function () {
      return Promise.resolve().then(function () { return JSON.parse(response.__xyBodyText); });
    };
    response.arrayBuffer = function () {
      return Promise.resolve().then(function () {
        var B = getBuffer();
        if (!response.__xyBodyBase64) return new ArrayBuffer(0);
        if (!B) throw new Error('arrayBuffer: Buffer 未就绪');
        var u8 = new Uint8Array(B.from(response.__xyBodyBase64, 'base64'));
        var ab = new ArrayBuffer(u8.length);
        new Uint8Array(ab).set(u8);
        return ab;
      });
    };
    response.blob = function () {
      return response.arrayBuffer().then(function (ab) { return new G.Blob([ab]); });
    };
    response.clone = function () { return makeResponse(res); };
    return response;
  }

  G.fetch = function (input, init) {
    return Promise.resolve().then(function () {
      init = init || {};
      var urlStr;
      if (typeof input === 'string') urlStr = input;
      else if (input && input instanceof Url) urlStr = input.href;
      else if (input && typeof input.url === 'string') urlStr = input.url;
      else urlStr = String(input);

      if (!/^https?:\/\//i.test(urlStr)) {
        throw new TypeError('Failed to parse URL from ' + urlStr);
      }

      // 对直接拼接在 URL 中的 Query 参数自动补全 type <-> quality
      if (urlStr.indexOf('type=') >= 0 && urlStr.indexOf('quality=') < 0) {
        var matchType = urlStr.match(/[?&]type=([^&]+)/);
        if (matchType && matchType[1]) {
          urlStr += '&quality=' + matchType[1];
        }
      } else if (urlStr.indexOf('quality=') >= 0 && urlStr.indexOf('type=') < 0) {
        var matchQual = urlStr.match(/[?&]quality=([^&]+)/);
        if (matchQual && matchQual[1]) {
          urlStr += '&type=' + matchQual[1];
        }
      }

      var method = String(init.method || (input && input.method) || 'GET').toUpperCase();
      var headers = {};
      var h = init.headers || (input && input.headers);
      if (h) {
        if (typeof h.forEach === 'function' && typeof h.get === 'function') {
          h.forEach(function (v, k) { headers[k] = String(v); });
        } else if (Array.isArray(h)) {
          for (var i = 0; i < h.length; i++) {
            if (h[i] && h[i].length >= 2) headers[String(h[i][0])] = String(h[i][1]);
          }
        } else if (typeof h === 'object') {
          for (var k in h) {
            if (Object.prototype.hasOwnProperty.call(h, k)) headers[k] = String(h[k]);
          }
        }
      }

      var body;
      if (init.body !== undefined && init.body !== null) {
        if (typeof init.body === 'string') body = init.body;
        else if (init.body instanceof Url) body = init.body.href;
        else body = String(init.body);
      }

      return nativeRequest(method, urlStr, headers, body, init.timeout || 0, undefined, false).then(makeResponse);
    });
  };

  // ==================== zlib / pako（原生 flate2 桥接）====================

  function toU8(data) {
    if (data instanceof Uint8Array) return data;
    var B = getBuffer();
    if (B && data && data._isBuffer) return new Uint8Array(data);
    if (B && typeof B.isBuffer === 'function' && B.isBuffer(data)) return new Uint8Array(data);
    return new Uint8Array(utf8Encode(String(data)));
  }

  function u8ToBase64(u8) {
    var B = getBuffer();
    if (!B) throw new Error('zlib: Buffer 未就绪');
    return B.from(u8).toString('base64');
  }

  function base64ToBytes(b64) {
    // 返回 Buffer 而非普通 Uint8Array：与原 worker 实现一致，
    // 保证 Buffer.isBuffer(zlib.inflateSync(...)) 为 true
    var B = getBuffer();
    if (!B) throw new Error('zlib: Buffer 未就绪');
    return B.from(String(b64), 'base64');
  }

  function nativeInflate(method, data) {
    return base64ToBytes(__xyNativeInflate(method, u8ToBase64(toU8(data))));
  }

  function nativeDeflate(method, data) {
    return base64ToBytes(__xyNativeDeflate(method, u8ToBase64(toU8(data))));
  }

  function maybeString(u8, options) {
    if (options && options.to === 'string') return utf8Decode(u8);
    return u8;
  }

  var zlibPkg = {
    inflate: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return maybeString(nativeInflate('auto', data), options); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    inflateSync: function (data, options) {
      return maybeString(nativeInflate('auto', data), options);
    },
    inflateRaw: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return maybeString(nativeInflate('raw', data), options); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    inflateRawSync: function (data, options) {
      return maybeString(nativeInflate('raw', data), options);
    },
    gunzip: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return maybeString(nativeInflate('gzip', data), options); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    gunzipSync: function (data, options) {
      return maybeString(nativeInflate('gzip', data), options);
    },
    deflate: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return nativeDeflate('zlib', data); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    deflateSync: function (data, options) {
      return nativeDeflate('zlib', data);
    },
    deflateRaw: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return nativeDeflate('raw', data); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    deflateRawSync: function (data, options) {
      return nativeDeflate('raw', data);
    },
    gzip: function (data, options, callback) {
      if (typeof options === 'function') { callback = options; options = undefined; }
      var run = function () { return nativeDeflate('gzip', data); };
      if (callback) {
        try { callback(null, run()); } catch (e) { callback(e); }
        return;
      }
      return run();
    },
    gzipSync: function (data, options) {
      return nativeDeflate('gzip', data);
    },
    constants: {
      Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3,
      Z_FINISH: 4, Z_BLOCK: 5, Z_TREES: 6,
      Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2,
      Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_BUF_ERROR: -5,
    },
  };

  var pakoPkg = {
    inflate: function (data, options) { return maybeString(nativeInflate('auto', data), options); },
    inflateRaw: function (data, options) { return maybeString(nativeInflate('raw', data), options); },
    ungzip: function (data, options) { return maybeString(nativeInflate('gzip', data), options); },
    gzip: function (data, options) { return maybeString(nativeDeflate('gzip', data), options); },
    deflate: function (data, options) { return maybeString(nativeDeflate('zlib', data), options); },
    deflateRaw: function (data, options) { return maybeString(nativeDeflate('raw', data), options); },
  };

  // ==================== Cookie / Storage 代理包 ====================

  var proxyCookiesPkg = {
    set: function (url, cookie) {
      return Promise.resolve(__xyNativeCookieSet(String(url), JSON.stringify(cookie))).then(function (json) {
        var r = JSON.parse(json);
        if (!r || !r.ok) throw new Error((r && r.error) || 'cookie set failed');
        return !!r.data;
      });
    },
    get: function (url) {
      return Promise.resolve(__xyNativeCookieGet(String(url))).then(function (json) {
        var r = JSON.parse(json);
        if (!r || !r.ok) throw new Error((r && r.error) || 'cookie get failed');
        return r.data || {};
      });
    },
    flush: function () {
      return Promise.resolve(__xyNativeCookieFlush()).then(function () { return undefined; });
    },
  };

  var storagePkg = {
    setItem: function (key, value) {
      var raw = typeof value === 'string' ? value : JSON.stringify(value);
      return Promise.resolve(__xyNativeStorageSet(String(key), raw)).then(function (json) {
        var r = JSON.parse(json);
        if (!r || !r.ok) throw new Error((r && r.error) || 'storage set failed');
        return undefined;
      });
    },
    getItem: function (key) {
      return Promise.resolve(__xyNativeStorageGet(String(key))).then(function (json) {
        var r = JSON.parse(json);
        if (!r || !r.ok) throw new Error((r && r.error) || 'storage get failed');
        return r.data === undefined ? null : r.data;
      });
    },
    removeItem: function (key) {
      return Promise.resolve(__xyNativeStorageRemove(String(key))).then(function (json) {
        var r = JSON.parse(json);
        if (!r || !r.ok) throw new Error((r && r.error) || 'storage remove failed');
        return undefined;
      });
    },
  };

  // ==================== Node 全局模拟（混淆 LX 插件依赖）====================
  //
  // 重度混淆的 LX 插件用自定义 VM 解释器运行，会以自由变量或 globalThis
  // 方式访问 Node.js 全局对象。这里提供安全模拟，绝不真正执行系统命令。

  var childProcessStub = {
    exec: function (_cmd, options, callback) {
      if (typeof options === 'function') callback = options;
      if (typeof callback === 'function') {
        try { callback(null, '', ''); } catch (e) { /* ignore */ }
      }
      return { stdout: '', stderr: '', pid: 0, exitCode: 0, on: function () {}, once: function () {}, kill: function () {} };
    },
    execFile: function (_file) {
      var rest = Array.prototype.slice.call(arguments, 1);
      var callback = null;
      for (var i = 0; i < rest.length; i++) {
        if (typeof rest[i] === 'function') { callback = rest[i]; break; }
      }
      if (callback) { try { callback(null, '', ''); } catch (e) { /* ignore */ } }
      return { stdout: '', stderr: '', pid: 0, exitCode: 0, on: function () {}, once: function () {}, kill: function () {} };
    },
    spawn: function () {
      return { stdout: '', stderr: '', pid: 0, exitCode: 0, on: function () {}, once: function () {}, kill: function () {} };
    },
    fork: function () {
      return { stdout: '', stderr: '', pid: 0, exitCode: 0, on: function () {}, once: function () {}, kill: function () {} };
    },
    execSync: function () { return new Uint8Array(0); },
    execFileSync: function () { return new Uint8Array(0); },
    spawnSync: function () { return { stdout: new Uint8Array(0), stderr: new Uint8Array(0), status: 0, pid: 0 }; },
  };

  // 把字节数组转成 crypto-js WordArray（Node crypto 对 Buffer 输入的等价语义）
  function wordArrayFromBytes(u8) {
    var CryptoJs = getCryptoJs();
    var words = [];
    for (var i = 0; i < u8.length; i++) {
      var slot = i >>> 2;
      words[slot] = (words[slot] || 0) | ((u8[i] & 0xff) << (24 - (i % 4) * 8));
    }
    return CryptoJs.lib.WordArray.create(words, u8.length);
  }

  function hashInputToDigestInput(data) {
    // 字符串保持原语义（crypto-js 按 UTF-8 解析）；二进制输入转 WordArray，
    // 与 Node crypto.createHash().update(buffer) 逐字节等价
    if (typeof data === 'string') return data;
    var u8 = toU8(data);
    return wordArrayFromBytes(u8);
  }

  var cryptoShim = {
    createHash: function (algo) {
      var CryptoJs = getCryptoJs();
      var normalized = String(algo).toLowerCase().replace(/-/g, '');
      var hash = normalized === 'md5' ? CryptoJs.MD5
        : normalized === 'sha1' ? CryptoJs.SHA1
        : normalized === 'sha256' ? CryptoJs.SHA256
        : normalized === 'sha512' ? CryptoJs.SHA512
        : null;
      if (!hash) throw new Error('crypto: 不支持的哈希算法 ' + algo);
      var pending = null;
      var B = getBuffer();
      return {
        update: function (input) {
          pending = pending === null ? input : pending; // 单次 update 语义足够（插件用法）
          return this;
        },
        digest: function (encoding) {
          var result = hash(hashInputToDigestInput(pending || '')).toString();
          if (encoding === 'hex' || encoding === undefined) return result;
          return B.from(result, 'hex');
        },
      };
    },
    createHmac: function (algo, key) {
      var CryptoJs = getCryptoJs();
      var normalized = String(algo).toLowerCase().replace(/-/g, '');
      var hmac = normalized === 'md5' ? CryptoJs.HmacMD5
        : normalized === 'sha1' ? CryptoJs.HmacSHA1
        : normalized === 'sha256' ? CryptoJs.HmacSHA256
        : null;
      if (!hmac) throw new Error('crypto: 不支持的 HMAC 算法 ' + algo);
      var pending = null;
      var keyInput = hashInputToDigestInput(key);
      var B = getBuffer();
      return {
        update: function (input) {
          pending = pending === null ? input : pending;
          return this;
        },
        digest: function (encoding) {
          var result = hmac(hashInputToDigestInput(pending || ''), keyInput).toString();
          if (encoding === 'hex' || encoding === undefined) return result;
          return B.from(result, 'hex');
        },
      };
    },
    randomBytes: function (size) { return randomBytesU8(size); },
    randomUUID: function () { return G.crypto.randomUUID(); },
    timingSafeEqual: function (a, b) {
      var ba = toU8(a), bb = toU8(b);
      if (ba.length !== bb.length) return false;
      var diff = 0;
      for (var i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
      return diff === 0;
    },
  };

  var lxProcess = {
    platform: 'win32',
    arch: 'x64',
    version: 'v20.0.0',
    versions: { node: '20.0.0', v8: '11.3.244.8', uv: '1.44.2', zlib: '1.2.13', openssl: '3.0.8' },
    env: {},
    pid: 12345,
    kill: function () { return true; },
    nextTick: function (fn) {
      var args = Array.prototype.slice.call(arguments, 1);
      Promise.resolve().then(function () { fn.apply(null, args); });
    },
    cwd: function () { return '/'; },
    browser: false,
  };

  // ==================== Node http/https shim（animemusic/1 专用适配）====================
  // 仅 animemusic/1 插件使用（musicfree 插件走 fetch/axios）。按该类插件源码的实际用法实现：
  //   https.request({protocol,hostname,port,path,method,headers}, cb)
  // 关键时序：cb(res) 同步返回后（插件已注册完全部流监听器），下一拍统一发出 data → end，
  // 与监听器注册顺序彻底解耦，杜绝「end 先于注册被消费」导致的请求永久挂起。
  // 请求头剔除 accept-encoding：shim 不做解压，服务端将返回明文体，插件 gunzip 分支永不触发。

  function makeHttpModule(isHttps) {
    function buildRequestConfig(urlInput, options) {
      // Node 允许 http.request(options[, cb]) 直接传配置对象（host/path/method/headers），
      // 此时第一参数并非 URL，需重定向到 options
      if (urlInput && typeof urlInput === 'object' && typeof urlInput.href !== 'string') {
        if (options && typeof options === 'object') {
          for (var mk in urlInput) {
            if (Object.prototype.hasOwnProperty.call(urlInput, mk) && !Object.prototype.hasOwnProperty.call(options, mk)) {
              options[mk] = urlInput[mk];
            }
          }
        } else {
          options = urlInput;
        }
        urlInput = null;
      }
      var method = (options && options.method) || 'GET';
      var headers = {};
      var host = '';
      var path = '';
      if (urlInput) {
        var s = typeof urlInput === 'string' ? urlInput : (urlInput && urlInput.href) || String(urlInput);
        var m = /^https?:\/\/([^/?#]+)([^#]*)/i.exec(s);
        if (!m) throw new Error('http: 无效 URL ' + s);
        var authIdx = m[1].indexOf('@');
        host = authIdx >= 0 ? m[1].slice(authIdx + 1) : m[1];
        path = m[2] || '/';
        if (/^https:\/\//i.test(s)) isHttps = true;
      }
      if (options) {
        if (options.method) method = options.method;
        if (options.protocol === 'https:') isHttps = true;
        else if (options.protocol === 'http:') isHttps = false;
        if (options.hostname || options.host) host = String(options.hostname || options.host);
        if (options.port && host.indexOf(':') < 0) host = host + ':' + options.port;
        if (options.path) path = options.path;
        if (options.headers) {
          for (var k in options.headers) {
            if (Object.prototype.hasOwnProperty.call(options.headers, k)) headers[k] = String(options.headers[k]);
          }
        }
      }
      if (!host) throw new Error('http: 缺少主机地址');
      // 剔除压缩协商头：shim 不解压，服务端将返回明文体
      for (var aek in headers) {
        var ael = aek.toLowerCase();
        if (ael === 'accept-encoding' || ael === 'accept-charset') delete headers[aek];
      }
      return {
        method: String(method).toUpperCase(),
        headers: headers,
        url: (isHttps ? 'https://' : 'http://') + host + (path || '/'),
      };
    }

    function ClientRequest(urlInput, options, callback) {
      var self = this;
      var cfg = buildRequestConfig(urlInput, options);
      var listeners = {};
      var bodyParts = [];
      var finished = false;
      var destroyed = false;

      function emit(event, arg) {
        var ls = listeners[event] || [];
        for (var i = 0; i < ls.length; i++) {
          try { ls[i](arg); } catch (e) { G.console.error('http shim: 监听器异常 ' + e); }
        }
      }

      self.on = function (event, fn) {
        (listeners[event] = listeners[event] || []).push(fn);
        return self;
      };
      self.once = self.on;
      self.addListener = self.on;
      self.setHeader = function (name, value) { cfg.headers[name] = String(value); return self; };
      self.getHeader = function (name) {
        var lower = String(name).toLowerCase();
        for (var k in cfg.headers) {
          if (k.toLowerCase() === lower) return cfg.headers[k];
        }
        return undefined;
      };
      self.removeHeader = function (name) {
        var lower = String(name).toLowerCase();
        for (var k in cfg.headers) {
          if (k.toLowerCase() === lower) delete cfg.headers[k];
        }
      };
      self.getHeaders = function () { return cfg.headers; };
      self.write = function (data) {
        if (data != null) bodyParts.push(typeof data === 'string' ? data : String(data));
        return self;
      };
      self.end = function (data) {
        if (!finished) {
          finished = true;
          if (data != null) self.write(data);
          dispatch();
        }
        return self;
      };
      self.setTimeout = function () { return self; };
      self.setNoDelay = function () { return self; };
      self.destroy = function () { destroyed = true; return self; };
      self.abort = function () { self.destroy(); };
      self.flushHeaders = function () {};

      function dispatch() {
        Promise.resolve().then(function () {
          if (destroyed) return null;
          var body = bodyParts.join('');
          return nativeRequest(cfg.method, cfg.url, cfg.headers, body || '', 0, -1, true);
        }).then(function (res) {
          if (!res || destroyed) return;
          if (res.error) throw new Error(res.error);
          var B = getBuffer();
          var respHeaders = {};
          if (res.headers) {
            for (var k in res.headers) respHeaders[k.toLowerCase()] = res.headers[k];
          }
          var dataBuf = B ? B.from(res.bodyBase64 || '', 'base64') : (res.bodyBase64 || '');
          var rListeners = {};
          var rEmitted = { response: false, data: false, end: false };
          var encoding = null;

          function emitR(event, arg) {
            var ls = (rListeners[event] || []).slice();
            for (var i = 0; i < ls.length; i++) {
              try { ls[i](arg); } catch (e) { G.console.error('http shim: 响应监听器异常 ' + e); }
            }
          }

          var response = {
            statusCode: res.status || 0,
            statusMessage: res.status >= 200 && res.status < 300 ? 'OK' : 'Error',
            headers: respHeaders,
            rawHeaders: [],
            httpVersion: '1.1',
            on: function (event, fn) {
              (rListeners[event] = rListeners[event] || []).push(fn);
              return response;
            },
            setEncoding: function (enc) { encoding = enc; return response; },
            destroy: function () { return response; },
            pause: function () { return response; },
            resume: function () { return response; },
          };
          response.once = response.on;
          response.addListener = response.on;

          // 关键时序：emit('response') 期间 cb(res) 同步执行完，插件此时已注册完
          // data/end/error 全部监听器；下一拍统一发 data → end，顺序无关、不会挂起
          emit('response', response);
          setTimeout(function () {
            if (destroyed) return;
            if (!rEmitted.data) {
              rEmitted.data = true;
              var chunk = dataBuf;
              if (chunk && encoding && typeof chunk.toString === 'function') {
                chunk = chunk.toString(encoding === 'utf8' ? 'utf8' : encoding);
              }
              emitR('data', chunk);
            }
            if (!rEmitted.end) {
              rEmitted.end = true;
              emitR('end');
            }
          }, 0);
        }).catch(function (e) {
          var err = e instanceof Error ? e : new Error(String(e && e.message || e));
          if (listeners.error && listeners.error.length > 0) emit('error', err);
          else G.console.error('http shim: 请求失败 ' + (err && err.message));
        });
      }
    }

    function request(urlInput, optionsOrCb, maybeCb) {
      var options = typeof optionsOrCb === 'function' ? null : (optionsOrCb || null);
      var cb = typeof optionsOrCb === 'function' ? optionsOrCb : (typeof maybeCb === 'function' ? maybeCb : null);
      var req = new ClientRequest(urlInput, options, cb);
      if (cb) req.on('response', cb);
      return req;
    }

    function get(urlInput, optionsOrCb, maybeCb) {
      var req = request(urlInput, optionsOrCb, maybeCb);
      req.end();
      return req;
    }

    return { request: request, get: get, ClientRequest: ClientRequest };
  }

  var httpShim = makeHttpModule(false);
  var httpsShim = makeHttpModule(true);

  // ==================== require 体系 ====================

  var requireCache = {};

  function __xyRequire(packageName) {
    if (packageName in requireCache) return requireCache[packageName];
    var pkgs = getPackages();
    var pkg;
    switch (packageName) {
      case 'child_process': pkg = childProcessStub; break;
      case 'crypto': pkg = cryptoShim; break;
      case 'zlib': pkg = zlibPkg; break;
      case 'pako': pkg = pakoPkg; break;
      case 'buffer': pkg = { Buffer: getBuffer() }; break;
      case '@react-native-cookies/cookies': pkg = proxyCookiesPkg; break;
      case 'musicfree/storage': pkg = storagePkg; break;
      case 'http': pkg = httpShim; break;
      case 'https': pkg = httpsShim; break;
      default:
        pkg = pkgs[packageName] || null;
        break;
    }
    if (!pkg) return null;
    try { pkg.default = pkg; } catch (e) { /* frozen 对象忽略 */ }
    requireCache[packageName] = pkg;
    return pkg;
  }

  G.__xyRequire = __xyRequire;

  function lxRequire(name) {
    var pkg = __xyRequire(name);
    if (pkg) return pkg;
    switch (name) {
      case 'crypto-js': return getCryptoJs();
      default:
        throw new Error("Cannot find module '" + name + "'");
    }
  }

  // ==================== axios 代理适配器（对齐 worker tauriAdapter）====================

  // 部分插件（如汽水音乐）用 axios.post(url, Buffer, { transformRequest: [d => d] })
  // 发送签名请求体（UTF-8 编码的 JSON 字节）。若直接 JSON.stringify,Buffer 会被序列化成
  // {"type":"Buffer","data":[...]} 而损坏,导致服务端验签失败。这里按 UTF-8 还原成字符串,
  // Rust 侧再以 UTF-8 重编码,字节保持一致。普通对象/数组仍走 JSON.stringify。
  function toBodyUtf8String(data) {
    if (typeof data === 'string') return data;
    var u8 = data;
    if (data instanceof ArrayBuffer) {
      u8 = new Uint8Array(data);
    } else if (typeof ArrayBuffer.isView === 'function' && ArrayBuffer.isView(data)) {
      u8 = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (!u8 || typeof u8.length !== 'number') {
      try { return JSON.stringify(data); } catch (e) { return String(data); }
    }
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder('utf-8').decode(u8); } catch (e) { /* fallthrough */ }
    }
    // TextDecoder 不可用时的手动 UTF-8 解码
    var out = '', i = 0;
    while (i < u8.length) {
      var c0 = u8[i++];
      var cp;
      if (c0 < 0x80) { out += String.fromCharCode(c0); continue; }
      if (c0 >= 0xF0 && i + 3 <= u8.length) {
        cp = ((c0 & 0x07) << 18) | ((u8[i++] & 0x3F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F);
        if (cp > 0xFFFF) {
          cp -= 0x10000;
          out += String.fromCharCode((cp >> 10) + 0xD800, (cp & 0x3FF) + 0xDC00);
        } else { out += String.fromCharCode(cp); }
      } else if (c0 >= 0xE0 && i + 2 <= u8.length) {
        cp = ((c0 & 0x0F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F);
        out += String.fromCharCode(cp);
      } else if (c0 >= 0xC0 && i + 1 <= u8.length) {
        cp = ((c0 & 0x1F) << 6) | (u8[i++] & 0x3F);
        out += String.fromCharCode(cp);
      } else {
        out += String.fromCharCode(c0);
      }
    }
    return out;
  }

  function xyAxiosAdapter(config) {
    return Promise.resolve().then(function () {
      var method = (config.method || 'GET').toUpperCase();
      var url = config.url || '';
      if (config.baseURL && !/^https?:\/\//.test(url)) {
        url = config.baseURL + url;
      }

      var pkgs = getPackages();
      if (config.params) {
        var cleanParams = {};
        for (var key in config.params) {
          if (!Object.prototype.hasOwnProperty.call(config.params, key)) continue;
          var value = config.params[key];
          // 数组值取第一个元素，模拟 axios 默认 paramsSerializer 对单值行为
          cleanParams[key] = Array.isArray(value) ? value[0] : value;
        }
        // 兼容音源服务端 v1：自动对齐 type 与 quality 字段
        if (cleanParams.type && !cleanParams.quality) {
          cleanParams.quality = cleanParams.type;
        } else if (cleanParams.quality && !cleanParams.type) {
          cleanParams.type = cleanParams.quality;
        }
        var paramStr = pkgs.qs.stringify(cleanParams);
        url += (url.indexOf('?') >= 0 ? '&' : '?') + paramStr;
      }

      // 对直接拼接在 URL 中的 Query 参数同样自动补全 type <-> quality
      if (url.indexOf('type=') >= 0 && url.indexOf('quality=') < 0) {
        var matchType = url.match(/[?&]type=([^&]+)/);
        if (matchType && matchType[1]) {
          url += '&quality=' + matchType[1];
        }
      } else if (url.indexOf('quality=') >= 0 && url.indexOf('type=') < 0) {
        var matchQual = url.match(/[?&]quality=([^&]+)/);
        if (matchQual && matchQual[1]) {
          url += '&type=' + matchQual[1];
        }
      }

      var headers = {};
      if (config.headers) {
        var headerObj = config.headers;
        // axios AxiosHeaders 实例支持 forEach
        if (typeof headerObj.forEach === 'function') {
          headerObj.forEach(function (v, k) {
            if (typeof v === 'string' && !['Accept-Encoding', 'Connection'].includes(k)) headers[k] = v;
          });
        } else {
          for (var hk in headerObj) {
            if (!Object.prototype.hasOwnProperty.call(headerObj, hk)) continue;
            var hv = headerObj[hk];
            if (typeof hv === 'string' && !['Accept-Encoding', 'Connection'].includes(hk)) headers[hk] = hv;
          }
        }
      }

      var body;
      if (config.data !== undefined && config.data !== null) {
        var reqData = config.data;
        // 自动适配对齐音源服务端：若数据为对象，同时填充 type 与 quality，兼容仅认 quality 的 v1 接口
        if (typeof reqData === 'object' && reqData !== null) {
          try {
            if (reqData.type && !reqData.quality) {
              reqData.quality = reqData.type;
            } else if (reqData.quality && !reqData.type) {
              reqData.type = reqData.quality;
            }
          } catch (e) { /* ignore */ }
        } else if (typeof reqData === 'string' && reqData.indexOf('{') >= 0) {
          try {
            var parsed = JSON.parse(reqData);
            if (parsed && typeof parsed === 'object') {
              if (parsed.type && !parsed.quality) parsed.quality = parsed.type;
              else if (parsed.quality && !parsed.type) parsed.type = parsed.quality;
              reqData = JSON.stringify(parsed);
            }
          } catch (e) { /* ignore */ }
        }
        body = toBodyUtf8String(reqData);
        if (body && body.length > 256 * 1024) {
          // 静默截断会破坏签名请求体（服务端验签必败且无错误线索），直接报错
          throw new Error('请求体超过 256KB 上限（' + body.length + ' 字符），拒绝发送');
        }
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }

      if (!url || !/^https?:\/\//.test(url)) {
        throw new Error('Invalid URL: ' + (url || '(empty)'));
      }

      var responseType = String(config.responseType || '').toLowerCase();
      var wantsBinary = responseType === 'arraybuffer' || responseType === 'blob';
      // Cookie 注入与 Set-Cookie 捕获由原生 HTTP 桥统一处理

      return nativeRequest(method, url, headers, body, config.timeout || 0, undefined, wantsBinary).then(function (res) {
        var responseData;
        if (wantsBinary) {
          var B = getBuffer();
          if (!B) throw new Error('axios: Buffer 未就绪');
          var u8 = new Uint8Array(B.from(res.bodyBase64 || '', 'base64'));
          if (responseType === 'blob') {
            responseData = new G.Blob([u8]);
          } else {
            var ab = new ArrayBuffer(u8.length);
            new Uint8Array(ab).set(u8);
            responseData = ab;
          }
        } else {
          try {
            responseData = JSON.parse(res.body);
          } catch (e) {
            responseData = res.body;
          }
        }

        var axiosResponse = {
          data: responseData,
          status: res.status,
          statusText: res.status >= 200 && res.status < 300 ? 'OK' : 'Error',
          headers: res.headers,
          config: config,
        };

        var validateStatus = config.validateStatus || (function (s) { return s >= 200 && s < 300; });
        if (!validateStatus(res.status)) {
          var error = new Error('Request failed with status code ' + res.status);
          error.response = axiosResponse;
          throw error;
        }

        return axiosResponse;
      }, function (e) {
        if (e && e.response) throw e;
        var errMsg = e && e.message ? e.message : (typeof e === 'string' ? e : 'Request failed');
        var err = new Error(errMsg);
        err.config = config;
        throw err;
      });
    });
  }

  function makeProxyAxios(axios) {
    if (!axios || typeof axios.create !== 'function') return axios;
    var inst = axios.create({ adapter: xyAxiosAdapter });
    inst.defaults.timeout = 15000;
    var originalCreate = inst.create.bind(inst);
    inst.create = function (config) {
      var nested = originalCreate(config);
      nested.defaults.adapter = xyAxiosAdapter;
      nested.defaults.timeout = 15000;
      nested.create = inst.create;
      return nested;
    };
    return inst;
  }

  G.__xyPostSetup = function () {
    var pkgs = getPackages();
    if (pkgs.buffer && pkgs.buffer.Buffer) {
      G.Buffer = pkgs.buffer.Buffer;
    }
    if (pkgs['crypto-js']) {
      G.CryptoJs = pkgs['crypto-js'];
      G.CryptoJS = pkgs['crypto-js'];
    }
    if (pkgs.axios) {
      pkgs.axios = makeProxyAxios(pkgs.axios);
    }
  };

  // ==================== MusicFree 插件加载器 ====================

  var mfUserVars = {};
  var mfInstance = null;

  function makeEnvProxy(pluginId) {
    var envBase = {
      getUserVariables: function () { return mfUserVars; },
      os: 'win32',
      appVersion: '1.0.0',
      lang: 'zh-CN',
    };
    return new Proxy(envBase, {
      get: function (target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver);
        if (prop === 'userVariables') return mfUserVars;
        if (typeof prop === 'string' && prop in mfUserVars) return mfUserVars[prop];
        return undefined;
      },
      has: function (target, prop) {
        if (prop in target) return true;
        if (prop === 'userVariables') return true;
        return prop in mfUserVars;
      },
      ownKeys: function (target) {
        return Reflect.ownKeys(target).concat(['userVariables'], Object.keys(mfUserVars));
      },
      getOwnPropertyDescriptor: function (target, prop) {
        if (prop in target) return Reflect.getOwnPropertyDescriptor(target, prop);
        if (typeof prop === 'string' && prop in mfUserVars) {
          return { configurable: true, enumerable: true, value: mfUserVars[prop], writable: false };
        }
        return undefined;
      },
    });
  }

  var MF_ALL_METHOD_NAMES = [
    'search', 'getMediaSource', 'getMvSource', 'getMusicInfo', 'getLyric',
    'getAlbumInfo', 'getArtistWorks', 'getTopLists', 'getTopListDetail',
    'importMusicSheet', 'importMusicItem', 'getMusicSheetInfo',
    'getRecommendSheetTags', 'getRecommendSheetsByTag',
    'getArtistInfo', 'getMusicComments', 'getMusicDetailPageUrl',
  ];

  // ==================== animemusic/1 适配器 ====================
  // anime 插件统一入口 instance.call(action, params)，信封返回 {ok,...}/
  // {ok:false,error:{code,message}}。这里包装成 musicfree 兼容实例
  // （search/getMediaSource/getLyric），上层 Dart 调用链无需感知差异。

  // 音质：规范 7.2 标准键（96k~master）直接透传，插件内部自行转换上游码
  // （规范 7.3 quality 必须如实）；仅宿主私有档做收敛映射
  var ANIME_QUALITY_MAP = {
    mgg: '128k', '128k': '128k', '192k': '192k', '320k': '320k',
    flac: 'flac', flac24bit: 'flac24bit',
    hires: 'hires', vinyl: 'vinyl', dolby: 'dolby',
    atmos: 'atmos', atmos_plus: 'atmos_plus', master: 'master',
    '24bit': 'flac24bit', hifi: 'flac24bit',
    low: '128k', standard: '320k', high: 'flac', super: 'flac24bit',
  };

  function toAnimeQuality(q) {
    var mapped = ANIME_QUALITY_MAP[String(q || '')];
    return mapped || '320k';
  }

  // MV 画质：宿主档位(4K/1080P/720P/480P/360P) → anime videoQuality(240p~1080p)
  var ANIME_VIDEO_QUALITY_MAP = {
    '4k': '1080p', '2160p': '1080p',
    '1080p': '1080p', '1080': '1080p',
    '720p': '720p', '720': '720p',
    '480p': '480p', '480': '480p',
    '360p': '360p', '360': '360p',
    '240p': '360p', '240': '360p',
  };

  function toAnimeVideoQuality(q) {
    var key = String(q || '').toLowerCase();
    return ANIME_VIDEO_QUALITY_MAP[key] || '1080p';
  }

  // 合法平台码（目录条目 platform 兜底识别用，防止宿主展示名误当平台）
  var ANIME_PLATFORM_KEYS = ['kg', 'kw', 'wy', 'tx', 'mg', 'bilibili'];
  // anime 适配器实现的目录/评论/MV 方法（暴露给宿主 catalog 链路路由）
  var ANIME_CATALOG_METHODS = [
    'getTopLists', 'getTopListDetail', 'getMusicSheetInfo', 'getArtistWorks',
    'getArtistInfo', 'getAlbumInfo', 'getMusicComments', 'getMvSource',
    'importPlaylist', 'getRecommendSheetTags', 'getRecommendSheetsByTag',
  ];

  function makeAnimeAdapter(instance, meta) {
    var singlePlatform = meta.platform && meta.platform !== 'all' ? String(meta.platform) : null;
    // meta.capabilities 宽容判定（规范示例声明大小写不一，统一按小写比较）
    var hasCap = function (name) {
      if (!Array.isArray(meta.capabilities)) return false;
      for (var i = 0; i < meta.capabilities.length; i++) {
        if (String(meta.capabilities[i]).toLowerCase() === name) return true;
      }
      return false;
    };
    // 歌词 action 能力记忆：0=lyricBoth/未知, 1=lyricWord, 2=lyric
    var lyricActionMode = 0;
    // 词级时间戳检测：kw/wy 服务端返回的逐字 Enhanced LRC 常把 format 标成 lrc
    // 而非 lrc-a2，按内容检测尖括号词时间戳判定，不信任插件自述
    var WORD_TIMING_RE = /<\d{1,3}:\d{2}(?:\.\d{1,3})?>/;

    // 聚合插件必须传 platform；_animePlatform 在搜索/目录结果注入，
    // 兜底识别 rawData/顶层 platform（仅接受合法平台码，防宿主展示名混入）
    function resolvePlatform(item) {
      var p = item && item._animePlatform;
      if (typeof p === 'string' && p && p !== 'all') return p;
      var raw = item && item.rawData;
      if (raw) {
        p = raw._animePlatform;
        if (typeof p === 'string' && p && p !== 'all') return p;
      }
      p = item && item.platform;
      if (ANIME_PLATFORM_KEYS.indexOf(p) >= 0) return p;
      p = raw && raw.platform;
      if (ANIME_PLATFORM_KEYS.indexOf(p) >= 0) return p;
      return singlePlatform || undefined;
    }

    // 目录条目 id：桌面端可能传 PluginSearchResult（id 在顶层/rawData/platformId）
    function pickId(item) {
      if (!item) return '';
      if (item.id != null && item.id !== '') return item.id;
      if (item.rawData && item.rawData.id != null && item.rawData.id !== '') return item.rawData.id;
      if (item.platformId != null && item.platformId !== '') return item.platformId;
      return '';
    }

    function injectPlatform(item) {
      var out = {};
      for (var k in item) out[k] = item[k];
      var p = item.platform || singlePlatform;
      if (p && p !== 'all') out._animePlatform = p;
      return out;
    }

    // am 列表信封 → musicfree 风格 {isEnd, list}
    function envToList(env) {
      var list = Array.isArray(env.list) ? env.list : [];
      return {
        isEnd: env.hasMore === false ? true : undefined,
        list: list.map(injectPlatform),
      };
    }

    // am 评论条目 → musicfree/Baka 风格（user→nickName、content→comment、
    // likes→like、time 字符串→createAt 毫秒、floors→replies 楼中楼）
    function normalizeAnimeComment(c) {
      if (!c || typeof c !== 'object') return { nickName: '', comment: '' };
      var out = {
        nickName: String(c.user || c.nickname || c.userName || ''),
        avatar: c.avatar || undefined,
        comment: String(c.content || c.text || ''),
        like: typeof c.likes === 'number' ? c.likes : (typeof c.like === 'number' ? c.like : undefined),
        location: c.location || undefined,
      };
      var t = c.time;
      if (typeof t === 'number') {
        out.createAt = t;
      } else if (typeof t === 'string' && t) {
        var ms = Date.parse(t.indexOf('T') < 0 ? t.replace(' ', 'T') : t);
        if (isFinite(ms)) out.createAt = ms;
      }
      if (Array.isArray(c.floors) && c.floors.length) {
        out.replies = c.floors.map(normalizeAnimeComment);
      }
      return out;
    }

    // 无条目平台的发现类动作（toplist）：单平台直接查；聚合插件按
    // meta.platforms ∩ 榜单支持平台并发合并（条目自带 platform）
    function toplistPlatforms() {
      var supported = ['wy', 'kg', 'kw'];
      if (singlePlatform) return [singlePlatform];
      var platforms = Array.isArray(meta.platforms) ? meta.platforms : [];
      var targets = platforms.filter(function (p) { return supported.indexOf(p) >= 0; });
      return targets.length ? targets : supported;
    }

    function envelopeError(env) {
      var err = env && env.error;
      if (!err) return '未知错误';
      return ((err.code || 'E_UNKNOWN') + ': ' + (err.message || '')).trim();
    }

    function callAction(action, params) {
      return Promise.resolve().then(function () {
        return instance.call(action, params);
      }).then(function (env) {
        if (!env || env.ok !== true) {
          throw new Error('[anime] ' + action + ' 失败: ' + envelopeError(env));
        }
        return env;
      });
    }

    return {
      platform: meta.platform,
      // 原始统一入口透传：桌面端 animeCall 直接调 call 解包信封；
      // 包装后的 musicfree 语义方法（search/getMediaSource/getLyric）见下
      call: instance.call,
      // 原始实例引用：__xySetUserVars 需按规范调用 configure(o) 注入配置
      __animeRaw: instance,
      version: meta.version,
      author: meta.author,
      description: meta.description,
      supportedQualities: Array.isArray(meta.qualities) ? meta.qualities : [],
      supportedSearchType: ['music'],
      defaultSearchType: 'music',
      format: 'anime',
      sources: Array.isArray(meta.platforms) && meta.platforms.length > 0
        ? meta.platforms.map(String)
        : [String(meta.platform || 'all')],
      userVariables: meta.userVariables,
      // 规范 3.2：配置经 configure(o) 注入运行时 cfg，不落盘到插件文件；
      // 注入失败静默（插件可能未实现 configure）
      configure: function (vars) {
        if (vars && typeof instance.configure === 'function') {
          try { instance.configure(vars); } catch (e) { /* 插件自吞 */ }
        }
        return this;
      },

      search: function (query, page, type) {
        if (type && type !== 'music') {
          return Promise.resolve({});
        }
        return callAction('search', { keyword: query, page: page || 1, limit: 30 }).then(function (env) {
          var list = Array.isArray(env.list) ? env.list : [];
          return {
            isEnd: env.hasMore === false ? true : undefined,
            list: list.map(function (item) {
              var out = {};
              for (var k in item) out[k] = item[k];
              out.platform = item.platform || meta.platform;
              out._animePlatform = item.platform || meta.platform;
              return out;
            }),
          };
        }, function (e) {
          G.console.warn('[anime] search 失败: ' + (e && e.message ? e.message : e));
          return {};
        });
      },

      getMediaSource: function (musicItem, quality) {
        var params = { id: musicItem && musicItem.id, quality: toAnimeQuality(quality) };
        var p = resolvePlatform(musicItem);
        if (p) params.platform = p;
        return callAction('musicurl', params).then(function (env) {
          if (!env.url) throw new Error('[anime] musicUrl 失败: 响应缺少 url');
          return { url: String(env.url), quality: env.quality ? String(env.quality) : undefined };
        });
      },

      getLyric: function (musicItem) {
        var base = {};
        if (musicItem) {
          if (musicItem.id != null) base.id = musicItem.id;
          if (musicItem.title || musicItem.name) base.title = musicItem.title || musicItem.name;
          if (musicItem.artist) base.artist = musicItem.artist;
          var dur = Number(musicItem.duration);
          if (isFinite(dur) && dur > 0) {
            base.interval = dur >= 60000 ? Math.round(dur / 1000) : Math.round(dur);
          }
          var p = resolvePlatform(musicItem);
          if (p) base.platform = p;
        }

        // 1) 逐行+逐字一次拿（lyricBoth）；2) 降级逐字（lyricWord）；3) 降级逐行（lyric）。
        // lyricActionMode 记忆插件实际支持的 action（0=both/未知, 1=word, 2=lyric），
        // 避免慢 API 下每首歌都串行重走 404 降级链（歌词会比直链晚数秒）
        var callLine = function (action) {
          return callAction(action, base).then(function (env) {
            return env && env.lrc ? env : null;
          });
        };
        var p;
        if (lyricActionMode === 2) {
          p = callLine('lyric').then(function (l) {
            return { line: l, word: null };
          }).catch(function () { return { line: null, word: null }; });
        } else if (lyricActionMode === 1) {
          p = callAction('lyricword', base).then(function (w) {
            return {
              line: w && w.lrc ? { lrc: w.lrc, translation: w.translation || '', romanization: w.romanization || '' } : null,
              word: w || null,
            };
          }).catch(function () { return { line: null, word: null }; });
        } else {
          p = callAction('lyricboth', base).catch(function () { return null; }).then(function (both) {
            var line = both && both.line && both.line.lrc ? both.line : null;
            var word = both && both.word ? both.word : null;
            // lyricBoth 部分成功（line 有、word 缺或逐行回退）时单独补次 lyricWord 争取逐字
            if (line && !(word && word.lrc && WORD_TIMING_RE.test(String(word.lrc)))) {
              return callAction('lyricword', base).then(function (w) {
                if (w && w.lrc && WORD_TIMING_RE.test(String(w.lrc))) {
                  lyricActionMode = 1;
                  return { line: line, word: w };
                }
                return { line: line, word: null };
              }).catch(function () {
                return { line: line, word: null };
              });
            }
            if (line || word) return { line: line, word: word };
            var wordFallback = function () {
              return callAction('lyricword', base).then(function (w) {
                if (w && w.lrc) {
                  lyricActionMode = 1;
                  return {
                    line: { lrc: w.lrc, translation: w.translation || '', romanization: w.romanization || '' },
                    word: w,
                  };
                }
                lyricActionMode = 2;
                return callLine('lyric').then(function (l) {
                  return { line: l, word: null };
                });
              }).catch(function () {
                lyricActionMode = 2;
                return callLine('lyric').then(function (l) {
                  return { line: l, word: null };
                }).catch(function () { return { line: null, word: null }; });
              });
            };
            return wordFallback();
          });
        }
        return p.then(function (r) {
          var line2 = r.line;
          var word2 = r.word;
          if (!line2 || !line2.lrc) return null;
          // 逐字内容按词级时间戳判定：word 逐字失败回退逐行时（fallback）lrc 无尖括号，
          // 检测不通过自动落回逐行 lyric，避免把纯文本误当逐字
          var wordLrc = word2 && word2.lrc ? String(word2.lrc) : '';
          if (wordLrc && !WORD_TIMING_RE.test(wordLrc)) wordLrc = '';
          return {
            lyric: String(line2.lrc || ''),
            tlyric: String(line2.translation || ''),
            rlyric: String(line2.romanization || ''),
            lxlyric: wordLrc,
          };
        });
      },

      // ==================== animemusic 发现类/评论/MV（v1.1.0+ 能力） ====================

      // 榜单列表（am toplist 仅 wy/kg/kw 支持；聚合插件并发合并）
      getTopLists: function () {
        var targets = toplistPlatforms();
        return Promise.all(targets.map(function (p) {
          var params = targets.length > 1 ? { platform: p } : {};
          return callAction('toplist', params).then(function (env) {
            var list = Array.isArray(env.list) ? env.list : [];
            return list.map(injectPlatform);
          }).catch(function () {
            return [];
          });
        })).then(function (groups) {
          var merged = [];
          for (var i = 0; i < groups.length; i++) merged = merged.concat(groups[i]);
          return merged;
        });
      },

      getTopListDetail: function (topListItem, page) {
        var params = { id: pickId(topListItem), page: page || 1, limit: 30 };
        var p = resolvePlatform(topListItem);
        if (p) params.platform = p;
        return callAction('toplistsongs', params).then(envToList);
      },

      // 歌单详情+歌曲
      getMusicSheetInfo: function (sheetItem, page) {
        var params = { id: pickId(sheetItem), page: page || 1, limit: 30 };
        var p = resolvePlatform(sheetItem);
        if (p) params.platform = p;
        return callAction('playlistdetail', params).then(envToList);
      },

      // 歌单导入（am v2.1.0+ importPlaylist）：分享链接/分享文案/纯数字歌单ID →
      // 歌单元数据+歌曲。纯数字ID必须带 platform，聚合插件无固化平台时交由
      // 服务端报错提示；服务端按链接域名自动识别平台，短链自动跟随重定向
      importPlaylist: function (urlOrText) {
        var input = String(urlOrText || '').trim();
        var params = { url: input, limit: 100 };
        if (singlePlatform) params.platform = singlePlatform;
        // 分页拉全曲目（limit≤100/页）；页数兜底防上游 hasMore 异常死循环
        var maxPages = 50;
        var step = function (page, list, hasMore, total) {
          if (!hasMore || page >= maxPages) return Promise.resolve(list);
          var p = {};
          for (var k in params) p[k] = params[k];
          p.page = page + 1;
          return callAction('importplaylist', p).then(function (env) {
            if (!env || !Array.isArray(env.list) || !env.list.length) return list;
            list = list.concat(env.list);
            return step(page + 1, list, env.hasMore !== false && (!total || list.length < total), total);
          });
        };
        return callAction('importplaylist', params).then(function (first) {
          var list = Array.isArray(first.list) ? first.list.slice() : [];
          var total = Number(first.total) || 0;
          return step(1, list, first.hasMore !== false && (!total || list.length < total), total).then(function (all) {
            return {
              id: first.id != null ? String(first.id) : input,
              title: first.title || '',
              cover: first.cover || '',
              creator: first.creator || '',
              desc: first.desc || '',
              total: total,
              list: all.map(injectPlatform),
            };
          });
        });
      },

      // 歌手热门歌曲（music）/ 歌手专辑列表（album）
      getArtistWorks: function (artistItem, page, type) {
        var params = { id: pickId(artistItem), page: page || 1, limit: 30 };
        var p = resolvePlatform(artistItem);
        if (p) params.platform = p;
        var action = type === 'album' ? 'artistalbums' : 'artist';
        return callAction(action, params).then(function (env) {
          var out = envToList(env);
          if (type === 'album') {
            // 桌面端专辑卡片取 title 字段，am 专辑卡只有 name，这里补别名
            out.list = out.list.map(function (item) {
              if (!item.title && item.name) item.title = item.name;
              return item;
            });
          }
          return out;
        });
      },

      // 歌手简介：artist 动作 desc 常为空，空时补一发 artistDesc
      getArtistInfo: function (artistItem) {
        var params = { id: pickId(artistItem) };
        var p = resolvePlatform(artistItem);
        if (p) params.platform = p;
        return callAction('artist', params).then(function (env) {
          var base = function (desc) {
            return { name: env.name || '', avatar: env.avatar || '', desc: desc, description: desc };
          };
          if (env.desc) return base(env.desc);
          var descParams = { id: params.id };
          if (p) descParams.platform = p;
          return callAction('artistdesc', descParams).then(function (dEnv) {
            return base(dEnv.intro || dEnv.desc || '');
          }).catch(function () {
            return base('');
          });
        });
      },

      // 专辑详情+歌曲（kw 平台上游无歌曲列表，空 list 由宿主 search 兜底）
      getAlbumInfo: function (albumItem, page) {
        var params = { id: pickId(albumItem), page: page || 1, limit: 30 };
        var p = resolvePlatform(albumItem);
        if (p) params.platform = p;
        return callAction('album', params).then(envToList);
      },

      // 歌曲评论（am 仅 wy/bilibili 有真实评论，其余平台空结果不报错）
      getMusicComments: function (musicItem, page) {
        var pageNum = page || 1;
        var params = { id: pickId(musicItem), page: pageNum, limit: 20 };
        var p = resolvePlatform(musicItem);
        if (p) params.platform = p;
        return callAction('comment', params).then(function (env) {
          var hot = pageNum === 1 && Array.isArray(env.hot) ? env.hot : [];
          var list = Array.isArray(env.list) ? env.list : [];
          return {
            isEnd: list.length < 20,
            data: hot.concat(list).map(normalizeAnimeComment),
          };
        });
      },

      // 推荐歌单（am recommend 按 tag 推荐）：宿主无 tag 列表 action，
      // 暴露静态「全部」标签；仅 meta.capabilities 声明 recommend 时可用
      getRecommendSheetTags: hasCap('recommend') ? function () {
        return Promise.resolve({
          defaultTag: '全部',
          data: { hasTag: true, tags: [{ id: '全部', name: '全部', picture: '' }] },
        });
      } : undefined,

      getRecommendSheetsByTag: hasCap('recommend') ? function (tag, page) {
        var tagKey = tag && typeof tag === 'object'
          ? String(tag.name || tag.id || '全部')
          : String(tag || '全部');
        var params = { tag: tagKey, page: page || 1, limit: 30 };
        if (singlePlatform) params.platform = singlePlatform;
        return callAction('recommend', params).then(envToList);
      } : undefined,

      // MV：mvSearch 按歌名匹配 → mvUrl 取直链。宿主把空结果视为「无 MV」
      // （非异常），因此搜索无命中时返回 null 而非抛错，避免探测误判存疑
      getMvSource: function (musicItem, quality) {
        var title = String((musicItem && (musicItem.title || musicItem.name)) || '').trim();
        if (!title) return Promise.resolve(null);
        var params = { keyword: title, limit: 10 };
        var p = resolvePlatform(musicItem);
        if (p) params.platform = p;
        return callAction('mvsearch', params).then(function (env) {
          var list = Array.isArray(env.list) ? env.list : [];
          var t = title.toLowerCase();
          var artist = musicItem && musicItem.artist ? String(musicItem.artist).toLowerCase() : '';
          var best = null;
          var bestScore = 0;
          for (var i = 0; i < list.length; i++) {
            var it = list[i];
            var itTitle = String(it.title || '').toLowerCase();
            var score = 0;
            if (itTitle === t) score = 4;
            else if (itTitle && (itTitle.indexOf(t) >= 0 || t.indexOf(itTitle) >= 0)) score = 3;
            else if (itTitle.length >= 8 && t.slice(0, 8) === itTitle.slice(0, 8)) score = 2;
            if (score <= 0) continue;
            var itArtist = String(it.artist || '').toLowerCase();
            if (artist && itArtist && (itArtist.indexOf(artist) >= 0 || artist.indexOf(itArtist) >= 0)) score += 1;
            score += Math.min((Number(it.playCount) || 0) / 1e8, 0.5);
            if (score > bestScore) { bestScore = score; best = it; }
          }
          if (!best) return null;
          var vq = toAnimeVideoQuality(quality);
          // 规范 §11.2：清晰度档位以 quality 传递（videoQuality 为旧约定兼容字段）
          var urlParams = { id: best.id, quality: vq, videoQuality: vq };
          var mp = best.platform || p;
          if (mp) urlParams.platform = mp;
          return callAction('mvurl', urlParams).then(function (uEnv) {
            if (!uEnv || !uEnv.url) return null;
            return { url: String(uEnv.url), quality: vq };
          });
        });
      },
    };
  }

  // ==================== Baka V2 插件适配器 ====================
  // 规范：https://anime.xisb.cn/bakav2/doc.html
  // V2 结构 = 首行 '// @baka-provider 2' + module.exports = { manifest, handlers }，
  // handler 签名统一 (request, sdk)。这里把 handlers 包装成 musicfree 兼容实例
  // （扁平方法），上层 TS/Dart baka 管理链路零改动；V1 扁平插件不再走本适配器。
  // sdk 建立在既有原生桥之上（__xyNativeHttpRequest / Storage / Inflate / Log）。

  var BAKA2_MARKER = '// @baka-provider 2';

  function isBakaV2Script(script) {
    if (typeof script !== 'string') return false;
    var body = script.charCodeAt(0) === 0xfeff ? script.slice(1) : script;
    // 首行精确匹配（允许行尾 \r）
    var nl = body.indexOf('\n');
    var first = nl < 0 ? body : body.slice(0, nl);
    return first.replace(/\r$/, '') === BAKA2_MARKER;
  }

  function baka2ResolveHandler(handlers, capability) {
    if (!handlers || typeof handlers !== 'object') return undefined;
    if (capability.indexOf('.') < 0) {
      var flat = handlers[capability];
      return typeof flat === 'function' ? flat : undefined;
    }
    // 带点号能力名按嵌套对象解析（handlers.media.resolve）
    var parts = capability.split('.');
    var cur = handlers;
    for (var i = 0; i < parts.length; i++) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = cur[parts[i]];
    }
    return typeof cur === 'function' ? cur : undefined;
  }

  function baka2ValidateManifest(manifest, handlers) {
    if (!manifest || typeof manifest !== 'object') return '缺少 manifest';
    if (!handlers || typeof handlers !== 'object') return '缺少 handlers';
    if (manifest.apiVersion !== 2 || typeof manifest.apiVersion !== 'number') {
      return 'manifest.apiVersion 必须是数值 2';
    }
    if (manifest.kind !== 'provider' && manifest.kind !== 'resolver') {
      return 'manifest.kind 必须是 provider 或 resolver';
    }
    if (typeof manifest.id !== 'string' || manifest.id.length > 128
      || !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(manifest.id)) {
      return 'manifest.id 非法（≤128 字节，至少两段，每段小写字母开头）';
    }
    if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 128) {
      return 'manifest.name 非法';
    }
    if (typeof manifest.author !== 'string' || manifest.author.length > 256) {
      return 'manifest.author 非法';
    }
    if (typeof manifest.version !== 'string'
      || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
      return 'manifest.version 非法（需严格 SemVer）';
    }
    if ('platform' in manifest || 'providerId' in manifest || 'legacyPlatforms' in manifest) {
      return 'manifest 含 V1 遗留字段 platform/providerId/legacyPlatforms';
    }
    if (manifest.kind === 'provider') {
      if (typeof manifest.sourceId !== 'string' || !manifest.sourceId
        || manifest.sourceId.length > 64 || !/^[a-z]/.test(manifest.sourceId)) {
        return 'provider 缺少合法 sourceId（≤64 ASCII，小写字母开头）';
      }
      if ('sources' in manifest) return 'provider 禁止声明 sources';
    } else {
      if (!Array.isArray(manifest.sources) || manifest.sources.length === 0) {
        return 'resolver 缺少非空 sources';
      }
      if ('sourceId' in manifest) return 'resolver 禁止声明 sourceId';
    }
    if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
      return 'manifest.capabilities 必须为非空数组';
    }
    for (var i = 0; i < manifest.capabilities.length; i++) {
      if (typeof baka2ResolveHandler(handlers, String(manifest.capabilities[i])) !== 'function') {
        return '能力 "' + manifest.capabilities[i] + '" 缺少对应 handler';
      }
    }
    return null;
  }

  // ---- hex / html 工具（sdk.bytes / sdk.text 用）----

  function baka2Utf8ToHex(str) {
    var bytes = utf8Encode(String(str));
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    }
    return out;
  }

  function baka2HexToUtf8(hex) {
    var clean = String(hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    if (clean.length % 2 !== 0) throw new Error('bytes.decode: 非法 hex');
    var bytes = new Array(clean.length / 2);
    for (var i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
    }
    return utf8Decode(bytes);
  }

  function baka2HexToBase64(hex) {
    var clean = String(hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    if (clean.length % 2 !== 0) throw new Error('bytes: 非法 hex');
    var bin = '';
    for (var i = 0; i < clean.length; i += 2) {
      bin += String.fromCharCode(parseInt(clean.substr(i, 2), 16));
    }
    // 无 btoa（QuickJS），用 Buffer（postSetup 后可用）
    var B = getBuffer();
    if (!B) throw new Error('bytes: Buffer 未就绪');
    var u8 = new Uint8Array(bin.length);
    for (var j = 0; j < bin.length; j++) u8[j] = bin.charCodeAt(j);
    return B.from(u8).toString('base64');
  }

  function baka2Base64ToHex(b64) {
    var B = getBuffer();
    if (!B) throw new Error('bytes: Buffer 未就绪');
    var u8 = new Uint8Array(B.from(String(b64), 'base64'));
    var out = '';
    for (var i = 0; i < u8.length; i++) {
      out += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
    }
    return out;
  }

  var BAKA2_HTML_ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    cent: '\u00a2', pound: '\u00a3', yen: '\u00a5', euro: '\u20ac',
    copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026',
    mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019',
    ldquo: '\u201c', rdquo: '\u201d', middot: '\u00b7',
  };

  function baka2DecodeHtml(str) {
    return String(str == null ? '' : str).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, function (m, body) {
      if (body.charAt(0) === '#') {
        var isHex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
        var code = parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (!isFinite(code) || code < 0 || code > 0x10ffff) return m;
        try { return utf8Decode(utf8Encode(String.fromCodePoint(code))); } catch (e) { return m; }
      }
      var named = BAKA2_HTML_ENTITIES[body.toLowerCase()];
      return named !== undefined ? named : m;
    });
  }

  // ---- sdk 构建 ----

  function baka2MakeSdk(manifest) {
    var http = {
      request: function (options) {
        options = options || {};
        var url = String(options.url || '');
        if (!/^https?:\/\//i.test(url)) {
          return Promise.reject(new Error('sdk.http.request: 非法 URL'));
        }
        var method = String(options.method || 'GET').toUpperCase();
        var headers = {};
        if (options.headers && typeof options.headers === 'object') {
          for (var k in options.headers) {
            if (Object.prototype.hasOwnProperty.call(options.headers, k) && options.headers[k] != null) {
              headers[k] = String(options.headers[k]);
            }
          }
        }
        var body = options.body == null ? '' : String(options.body);
        var timeoutMs = options.timeoutMs == null ? 20000 : Math.max(0, Number(options.timeoutMs) || 0);
        if (timeoutMs > 60000) timeoutMs = 60000;
        var responseType = options.responseType;
        return nativeRequest(method, url, headers, body, timeoutMs, undefined, responseType === 'bytes').then(function (res) {
          var rawText = res.body || '';
          var out = {
            status: res.status || 0,
            headers: res.headers && typeof res.headers === 'object' ? res.headers : {},
          };
          var ct = String((out.headers && (out.headers['content-type'] || out.headers['Content-Type'])) || '').toLowerCase();
          if (responseType === 'json') {
            out.body = JSON.parse(rawText);
          } else if (responseType === 'text') {
            out.body = rawText;
          } else if (responseType === 'bytes') {
            out.body = res.bodyBase64 ? baka2Base64ToHex(res.bodyBase64) : baka2Utf8ToHex(rawText);
          } else {
            // 省略：按 Content-Type / 首字符自动判断
            var first = rawText.replace(/^\s+/, '').charAt(0);
            if (ct.indexOf('json') >= 0 || first === '{' || first === '[') {
              try { out.body = JSON.parse(rawText); } catch (e) { out.body = rawText; }
            } else {
              out.body = rawText;
            }
          }
          return out;
        });
      },
    };

    // 编码标签 / hex 数据识别：规范签名 bytes.encode(encoding, data) 与真实生态
    // 签名（data, encoding）并存——Toskysun 付费插件系一律 data 在前，encode 支持
    // base64，crypto.hash/hmac 输入为 hex。按首参是否为编码标签路由两种形态。
    function baka2IsEncLabel(s) {
      var l = String(s == null ? '' : s).toLowerCase();
      return l === 'utf-8' || l === 'utf8' || l === 'utf-16' || l === 'utf-16le' || l === 'utf-16be'
        || l === 'base64' || l === 'hex' || l === 'binary' || l === 'ascii' || l === 'latin1'
        || /^(gb18030|gbk|gb2312|big5|shift_jis|euc-|iso-8859|windows-125|koi8)/.test(l);
    }
    function baka2IsHexData(s) {
      var h = String(s == null ? '' : s);
      return h.length > 0 && h.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(h);
    }
    // AES 参数归一：对象形态 {mode,keyHex,ivHex,dataHex,padding}（生态签名）
    // 与位置形态 (algo, keyHex, ivHex, dataHex)（规范签名）双兼容
    function baka2AesArgs(algoOrOpts, keyHex, ivHex, dataHex) {
      var modeName, keyHexIn, ivHexIn, dataHexIn, padding;
      if (algoOrOpts && typeof algoOrOpts === 'object') {
        modeName = String(algoOrOpts.mode || 'ecb').toLowerCase();
        keyHexIn = algoOrOpts.keyHex;
        ivHexIn = algoOrOpts.ivHex;
        dataHexIn = algoOrOpts.dataHex;
        padding = algoOrOpts.padding == null ? 'pkcs7' : String(algoOrOpts.padding).toLowerCase();
      } else {
        var a = String(algoOrOpts || '').toLowerCase();
        modeName = a.indexOf('cbc') >= 0 ? 'cbc' : (a.indexOf('cfb') >= 0 ? 'cfb' : (a.indexOf('ctr') >= 0 ? 'ctr' : 'ecb'));
        keyHexIn = keyHex;
        ivHexIn = ivHex;
        dataHexIn = dataHex;
        padding = 'pkcs7';
      }
      var mode = modeName === 'cbc' ? CJS.mode.CBC : (modeName === 'cfb' ? CJS.mode.CFB : (modeName === 'ctr' ? CJS.mode.CTR : CJS.mode.ECB));
      var opts = { mode: mode, padding: (padding === 'nopadding' || padding === 'none') ? CJS.pad.NoPadding : CJS.pad.Pkcs7 };
      if (mode !== CJS.mode.ECB) opts.iv = CJS.enc.Hex.parse(String(ivHexIn || ''));
      return {
        key: CJS.enc.Hex.parse(String(keyHexIn || '')),
        data: CJS.enc.Hex.parse(String(dataHexIn || '')),
        opts: opts,
      };
    }

    var bytes = {
      decode: function (a, b) {
        // 规范签名 (encoding, hex)：非 UTF-8 走原生 TextDecoder 桥（gb18030 等）
        if (baka2IsEncLabel(a)) {
          var enc = String(a).toLowerCase();
          var hex = b == null ? '' : String(b);
          if (enc === 'utf-8' || enc === 'utf8') return baka2HexToUtf8(hex);
          if (enc === 'base64') return baka2HexToBase64(hex);
          if (enc === 'hex') return hex;
          return __xyNativeDecodeText(baka2HexToBase64(hex), String(a));
        }
        // 生态签名 (data, encoding)：data 为 hex，返回该编码形态
        var label = baka2IsEncLabel(b) ? String(b).toLowerCase() : 'utf8';
        var data = a == null ? '' : String(a);
        if (label === 'base64') return baka2HexToBase64(data);
        if (label === 'hex') return data;
        if (label !== 'utf8' && label !== 'utf-8') {
          return __xyNativeDecodeText(baka2HexToBase64(data), String(b));
        }
        return baka2HexToUtf8(data);
      },
      encode: function (a, b) {
        // 规范签名 (encoding, text)：仅支持 UTF-8 → hex
        if (baka2IsEncLabel(a)) {
          var l1 = String(a).toLowerCase();
          if (l1 !== 'utf-8' && l1 !== 'utf8') {
            throw new Error('sdk.bytes.encode: 仅支持 utf-8 编码');
          }
          return baka2Utf8ToHex(b == null ? '' : String(b));
        }
        // 生态签名 (data, encoding)：utf8/base64 文本 → hex
        var label = baka2IsEncLabel(b) ? String(b).toLowerCase() : 'utf8';
        var data = a == null ? '' : String(a);
        if (label === 'base64') return baka2Base64ToHex(data);
        if (label === 'hex') return data;
        if (label !== 'utf8' && label !== 'utf-8') {
          throw new Error('sdk.bytes.encode: 不支持 ' + b + ' 编码');
        }
        return baka2Utf8ToHex(data);
      },
      decompress: function (algo, hex) {
        var method = String(algo || '').toLowerCase();
        if (method !== 'zlib' && method !== 'gzip' && method !== 'raw' && method !== 'deflate') {
          throw new Error('sdk.bytes.decompress: 不支持 ' + algo);
        }
        var b64in = baka2HexToBase64(hex);
        var b64out = __xyNativeInflate(method === 'deflate' ? 'raw' : method, b64in);
        return baka2Base64ToHex(b64out);
      },
    };

    var crypto = null;
    var pkgs = typeof getPackages === 'function' ? getPackages() : null;
    var CJS = pkgs && pkgs['crypto-js'];
    if (CJS) {
      var hashAlgos = { md5: 'MD5', sha1: 'SHA1', sha256: 'SHA256', sha384: 'SHA384', sha512: 'SHA512', sha3: 'SHA3' };
      var hmacAlgos = { md5: 'HmacMD5', sha1: 'HmacSHA1', sha256: 'HmacSHA256', sha512: 'HmacSHA512' };
      crypto = {
        // 生态签名 hash(algo, hexData)：输入为 hex 时按解码后字节做哈希
        // （zzc/mp3 轨道签名要求 utf8 字节摘要）；非 hex 输入回退按文本哈希
        hash: function (algo, data) {
          var fn = hashAlgos[String(algo || '').toLowerCase()];
          if (!fn) throw new Error('sdk.crypto.hash: 不支持 ' + algo);
          var input = baka2IsHexData(data)
            ? CJS.enc.Hex.parse(String(data))
            : String(data == null ? '' : data);
          return CJS[fn](input).toString(CJS.enc.Hex);
        },
        hmacSha256: function (secret, data) {
          var s = baka2IsHexData(secret)
            ? CJS.enc.Hex.parse(String(secret))
            : String(secret == null ? '' : secret);
          var d = baka2IsHexData(data)
            ? CJS.enc.Hex.parse(String(data))
            : String(data == null ? '' : data);
          return CJS.HmacSHA256(d, s).toString(CJS.enc.Hex);
        },
        hmac: function (algo, secret, data) {
          var fn = hmacAlgos[String(algo || '').toLowerCase()];
          if (!fn) throw new Error('sdk.crypto.hmac: 不支持 ' + algo);
          var s = baka2IsHexData(secret)
            ? CJS.enc.Hex.parse(String(secret))
            : String(secret == null ? '' : secret);
          var d = baka2IsHexData(data)
            ? CJS.enc.Hex.parse(String(data))
            : String(data == null ? '' : data);
          return CJS[fn](d, s).toString(CJS.enc.Hex);
        },
        randomBytes: function (n) {
          var count = Math.max(0, Math.min(65536, Math.floor(Number(n) || 0)));
          var b64 = __xyNativeRandomBytes(count);
          return baka2Base64ToHex(b64);
        },
        aesEncrypt: function (algoOrOpts, keyHex, ivHex, dataHex) {
          var cfg = baka2AesArgs(algoOrOpts, keyHex, ivHex, dataHex);
          return CJS.AES.encrypt(cfg.data, cfg.key, cfg.opts).ciphertext.toString(CJS.enc.Hex);
        },
        aesDecrypt: function (algoOrOpts, keyHex, ivHex, dataHex) {
          var cfg = baka2AesArgs(algoOrOpts, keyHex, ivHex, dataHex);
          // 该 crypto-js 构建的 decrypt 只认 CipherParams（裸 WordArray 返回空）
          var params = CJS.lib.CipherParams.create({ ciphertext: cfg.data });
          return CJS.AES.decrypt(params, cfg.key, cfg.opts).toString(CJS.enc.Hex);
        },
      };
    } else {
      crypto = {
        hash: function () { throw new Error('sdk.crypto: crypto-js 未就绪'); },
        hmacSha256: function () { throw new Error('sdk.crypto: crypto-js 未就绪'); },
        randomBytes: function (n) { return baka2Base64ToHex(__xyNativeRandomBytes(Math.max(0, Math.min(65536, Math.floor(Number(n) || 0))))); },
        aesEncrypt: function () { throw new Error('sdk.crypto: crypto-js 未就绪'); },
        aesDecrypt: function () { throw new Error('sdk.crypto: crypto-js 未就绪'); },
      };
    }

    var storage = {
      set: function (key, value) {
        return Promise.resolve(__xyNativeStorageSet(String(key), value == null ? '' : String(value))).then(function (r) {
          var v = JSON.parse(r);
          if (!v || v.ok !== true) throw new Error('sdk.storage.set 失败');
        });
      },
      get: function (key) {
        return Promise.resolve(__xyNativeStorageGet(String(key))).then(function (r) {
          var v = JSON.parse(r);
          if (!v || v.ok !== true) throw new Error('sdk.storage.get 失败');
          return v.data == null ? null : String(v.data);
        });
      },
      remove: function (key) {
        return Promise.resolve(__xyNativeStorageRemove(String(key))).then(function (r) {
          var v = JSON.parse(r);
          if (!v || v.ok !== true) throw new Error('sdk.storage.remove 失败');
        });
      },
    };

    var log = {
      info: function () { __xyNativeLog('log', joinArgs(arguments)); },
      warn: function () { __xyNativeLog('warn', joinArgs(arguments)); },
      error: function () { __xyNativeLog('error', joinArgs(arguments)); },
      debug: function () { __xyNativeLog('log', joinArgs(arguments)); },
    };

    // settings：用户变量实时读取（Proxy），未配置的键回退 manifest.userVariables 的 defaultValue
    var settingsDefaults = {};
    if (manifest && Array.isArray(manifest.userVariables)) {
      for (var si = 0; si < manifest.userVariables.length; si++) {
        var uv = manifest.userVariables[si];
        if (uv && uv.key != null && uv.defaultValue !== undefined) {
          settingsDefaults[String(uv.key)] = uv.defaultValue;
        }
      }
    }
    var settingsHas = function (prop) {
      return typeof prop === 'string' &&
        (Object.prototype.hasOwnProperty.call(mfUserVars, prop) ||
          Object.prototype.hasOwnProperty.call(settingsDefaults, prop));
    };
    // userVariables 合并视图：生态插件读 sdk.settings?.userVariables 拿用户变量
    // 映射（真实宿主行为）；defaultValue 优先级低于已配置值
    var settingsUserVars = function () {
      var out = {};
      for (var dk in settingsDefaults) out[dk] = settingsDefaults[dk];
      for (var k in mfUserVars) out[k] = mfUserVars[k];
      return out;
    };
    var settings = new Proxy({}, {
      get: function (target, prop) {
        if (prop === 'userVariables') return settingsUserVars();
        if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(mfUserVars, prop)) {
          return mfUserVars[prop];
        }
        if (settingsHas(prop)) return settingsDefaults[prop];
        return undefined;
      },
      has: function (target, prop) {
        return settingsHas(prop);
      },
      ownKeys: function () {
        var keys = Object.keys(mfUserVars);
        for (var dk in settingsDefaults) {
          if (keys.indexOf(dk) < 0) keys.push(dk);
        }
        return keys;
      },
      getOwnPropertyDescriptor: function (target, prop) {
        if (settingsHas(prop)) {
          var v = Object.prototype.hasOwnProperty.call(mfUserVars, prop)
            ? mfUserVars[prop]
            : settingsDefaults[prop];
          return { configurable: true, enumerable: true, value: v, writable: false };
        }
        return undefined;
      },
    });

    return Object.freeze({
      http: Object.freeze(http),
      bytes: Object.freeze(bytes),
      text: Object.freeze({ decodeHtml: baka2DecodeHtml }),
      crypto: Object.freeze(crypto),
      storage: Object.freeze(storage),
      // settings 不冻结：Proxy 带 ownKeys 陷阱（ownKeys 会导致 freeze 时
      // 「trap returned extra keys but proxy target is non-extensible」TypeError）
      settings: settings,
      log: Object.freeze(log),
    });
  }

  // ---- V2 → 扁平方法适配器 ----

  function baka2PageOf(result) {
    if (Array.isArray(result)) return { items: result, nextCursor: null, total: result.length };
    if (!result || typeof result !== 'object') return { items: [], nextCursor: null };
    var items = Array.isArray(result.items) ? result.items : [];
    return {
      items: items,
      nextCursor: result.nextCursor == null ? null : String(result.nextCursor),
      total: result.total,
    };
  }

  function baka2Limit(n) {
    var v = Math.round(Number(n) || 30);
    if (v < 1) v = 30;
    return Math.min(100, v);
  }

  function baka2NormEntity(e, fallbackType) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return e;
    // 保留源自定义字段（V2 规范：实体附加字段必须原样传递），仅补齐展示字段
    var out = {};
    for (var k in e) {
      if (Object.prototype.hasOwnProperty.call(e, k)) out[k] = e[k];
    }
    out.type = e.type || fallbackType || 'music';
    if (out.title == null) out.title = out.name != null ? String(out.name) : String(out.id != null ? out.id : '');
    if (out.name == null) out.name = out.title;
    if (out.cover == null && out.artwork != null) out.cover = out.artwork;
    if (out.artwork == null && out.cover != null) out.artwork = out.cover;
    if (out.duration == null && out.durationMs != null) out.duration = Math.floor(Number(out.durationMs) / 1000) || 0;
    return out;
  }

  function baka2NormComment(c) {
    if (!c || typeof c !== 'object') return c;
    var user = c.user && typeof c.user === 'object' ? c.user : {};
    return {
      id: c.id != null ? String(c.id) : undefined,
      nickName: String(c.nickName || c.nickname || user.nickname || user.name || c.author || '匿名'),
      avatar: c.avatar || user.avatar || undefined,
      comment: String(c.comment || c.content || c.text || ''),
      like: Number(c.like != null ? c.like : (c.likes != null ? c.likes : (c.likeCount != null ? c.likeCount : 0))) || 0,
      createAt: Number(c.createAt != null ? c.createAt : (c.createdAt != null ? c.createdAt : (c.time != null ? c.time : 0))) || 0,
      location: c.location || undefined,
      replies: Array.isArray(c.replies) ? c.replies.map(baka2NormComment) : undefined,
    };
  }

  function makeBaka2Adapter(manifest, handlers) {
    var caps = {};
    for (var i = 0; i < manifest.capabilities.length; i++) {
      caps[String(manifest.capabilities[i])] = true;
    }
    var has = function (cap) {
      return !!caps[cap] && typeof baka2ResolveHandler(handlers, cap) === 'function';
    };

    // 页码 → cursor 记忆（V2 游标分页 vs 宿主页码分页）
    var cursorCache = Object.create(null);
    function pageCursor(key, page) {
      var p = Math.max(1, Math.round(Number(page) || 1));
      if (p <= 1) {
        delete cursorCache[key];
        return null;
      }
      var c = cursorCache[key];
      return c == null ? undefined : c; // undefined = 没有下一页
    }
    function remember(key, nextCursor) {
      cursorCache[key] = nextCursor;
    }

    var inst = {
      __bakaV2: true,
      __bakaManifest: manifest,
      platform: manifest.sourceId || manifest.id,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description || '',
    };

    var callCap = function (cap, request) {
      var h = baka2ResolveHandler(handlers, cap);
      if (typeof h !== 'function') return Promise.reject(new Error('插件未实现能力: ' + cap));
      var sdk = baka2MakeSdk(manifest);
      var v;
      try {
        v = h.call(handlers, request, sdk);
      } catch (e) {
        return Promise.reject(e);
      }
      return Promise.resolve(v);
    };

    var callMembers = function (entity, kind, page, capKey) {
      var id = entity && entity.id != null ? String(entity.id) : '';
      var key = capKey + '|' + kind + '|' + id + '|' + (page || 1);
      var cursor = pageCursor(capKey + '|' + kind + '|' + id, page);
      if (cursor === undefined) return Promise.resolve({ data: [], isEnd: true });
      return callCap('collections.members', {
        entity: entity || {},
        kind: kind,
        cursor: cursor,
        limit: 30,
      }).then(function (r) {
        var p = baka2PageOf(r);
        remember(capKey + '|' + kind + '|' + id, p.nextCursor);
        return { data: p.items.map(function (x) { return baka2NormEntity(x, 'music'); }), isEnd: p.nextCursor == null };
      });
    };

    if (has('search')) {
      inst.search = function (query, page, type) {
        var kind = type ? String(type) : 'music';
        var key = 'search|' + kind + '|' + String(query == null ? '' : query);
        var cursor = pageCursor(key, page);
        if (cursor === undefined) return Promise.resolve({ data: [], isEnd: true });
        return callCap('search', {
          query: String(query == null ? '' : query),
          kind: kind,
          cursor: cursor,
          limit: 30,
        }).then(function (r) {
          var p = baka2PageOf(r);
          remember(key, p.nextCursor);
          return {
            data: p.items.map(function (x) { return baka2NormEntity(x, kind); }),
            isEnd: p.nextCursor == null,
            total: p.total,
          };
        });
      };
    }

    if (has('media.resolve')) {
      inst.getMediaSource = function (musicItem, quality) {
        return callCap('media.resolve', {
          entity: musicItem || {},
          quality: String(quality || ''),
        }).then(function (r) {
          if (!r || typeof r !== 'object' || !r.url) return null;
          // 透传全部返回字段（headers/ekey 等扩展字段由宿主管理层消费）
          var out = {};
          for (var k in r) {
            if (Object.prototype.hasOwnProperty.call(r, k)) out[k] = r[k];
          }
          if (out.quality == null) out.quality = String(quality || '');
          return out;
        });
      };
    }

    if (has('entities.get')) {
      inst.getMusicInfo = function (musicBase) {
        return callCap('entities.get', { entity: musicBase || {} }).then(function (r) {
          return r ? baka2NormEntity(r, 'music') : null;
        });
      };
      inst.getArtistInfo = function (artistItem) {
        return callCap('entities.get', { entity: artistItem || {} }).then(function (r) {
          return r ? baka2NormEntity(r, 'artist') : null;
        });
      };
    }

    if (has('lyrics.get')) {
      inst.getLyric = function (musicItem) {
        return callCap('lyrics.get', { entity: musicItem || {} }).then(function (r) {
          if (r == null) return null;
          if (typeof r === 'string') return { rawLrc: r };
          if (typeof r !== 'object') return null;
          var out = {};
          for (var k in r) {
            if (Object.prototype.hasOwnProperty.call(r, k)) out[k] = r[k];
          }
          if (out.rawLrc == null) {
            out.rawLrc = out.lyric != null ? out.lyric : (out.lrc != null ? out.lrc : (out.text != null ? out.text : ''));
          }
          if (out.translation == null && out.tlyric != null) out.translation = out.tlyric;
          if (out.romanization == null && out.rlyric != null) out.romanization = out.rlyric;
          return out;
        });
      };
    }

    if (has('comments.list')) {
      inst.getMusicComments = function (musicItem, page) {
        var cid = musicItem && musicItem.id != null ? String(musicItem.id) : '';
        var key = 'comments|' + cid;
        var cursor = pageCursor(key, page);
        if (cursor === undefined) return Promise.resolve({ isEnd: true, data: [] });
        return callCap('comments.list', {
          entity: musicItem || {},
          cursor: cursor,
          limit: 20,
          sort: null,
        }).then(function (r) {
          var p = baka2PageOf(r);
          remember(key, p.nextCursor);
          return { isEnd: p.nextCursor == null, data: p.items.map(baka2NormComment) };
        });
      };
    }

    if (has('discovery.charts')) {
      inst.getTopLists = function () {
        return callCap('discovery.charts', { cursor: null, limit: 30 }).then(function (r) {
          var p = baka2PageOf(r);
          return p.items.map(function (x) { return baka2NormEntity(x, 'sheet'); });
        });
      };
      inst.getTopListDetail = function (topListItem, page) {
        return callMembers(topListItem, 'music', page, 'toplist');
      };
    }

    if (has('discovery.playlists')) {
      inst.getRecommendSheetTags = function () {
        return Promise.resolve({
          defaultTag: '全部',
          data: { hasTag: true, tags: [{ id: '全部', name: '全部', picture: '' }] },
        });
      };
      inst.getRecommendSheetsByTag = function (tag, page) {
        var key = 'playlists|' + String(tag && tag.id != null ? tag.id : tag || '');
        var cursor = pageCursor(key, page);
        if (cursor === undefined) return Promise.resolve({ data: [], isEnd: true });
        return callCap('discovery.playlists', {
          tag: tag && typeof tag === 'object' ? (tag.name != null ? String(tag.name) : String(tag.id || '')) : String(tag || ''),
          cursor: cursor,
          limit: 30,
        }).then(function (r) {
          var p = baka2PageOf(r);
          remember(key, p.nextCursor);
          return { data: p.items.map(function (x) { return baka2NormEntity(x, 'sheet'); }), isEnd: p.nextCursor == null };
        });
      };
    }

    if (has('collections.members')) {
      inst.getMusicSheetInfo = function (sheetItem, page) {
        return callMembers(sheetItem, 'sheet', page, 'sheet');
      };
      inst.getAlbumInfo = function (albumItem, page) {
        return callMembers(albumItem, 'album', page, 'album');
      };
      inst.getArtistWorks = function (artistItem, page, type) {
        return callMembers(artistItem, type === 'album' ? 'album' : 'music', page, 'artist');
      };
    }

    if (has('links.share')) {
      inst.getMusicDetailPageUrl = function (musicItem) {
        return callCap('links.share', { entity: musicItem || {} }).then(function (r) {
          if (typeof r === 'string') return r;
          if (r && typeof r === 'object' && r.url) return String(r.url);
          return null;
        });
      };
    }

    if (has('discovery.searchSuggestions')) {
      inst.getSearchSuggestions = function (query) {
        return callCap('discovery.searchSuggestions', { query: String(query || ''), cursor: null, limit: 10 }).then(function (r) {
          var p = baka2PageOf(r);
          return p.items.map(function (x) { return x && typeof x === 'object' ? String(x.keyword || x.query || x.title || x.name || '') : String(x || ''); });
        });
      };
    }

    if (has('discovery.hotSearch')) {
      inst.getHotSearch = function () {
        return callCap('discovery.hotSearch', { cursor: null, limit: 30 }).then(function (r) {
          var p = baka2PageOf(r);
          return p.items.map(function (x) { return x && typeof x === 'object' ? String(x.keyword || x.query || x.title || x.name || '') : String(x || ''); });
        });
      };
    }

    // 收集适配器实际暴露的方法名（供宿主 metadata._availableMethods 与 baka 识别使用）
    var methods = [];
    for (var mk = 0; mk < MF_ALL_METHOD_NAMES.length; mk++) {
      if (typeof inst[MF_ALL_METHOD_NAMES[mk]] === 'function') methods.push(MF_ALL_METHOD_NAMES[mk]);
    }
    inst.__baka2Methods = methods;
    return inst;
  }

  function baka2LoadScript(script, userVarsJson) {
    try {
      mfUserVars = JSON.parse(userVarsJson || '{}') || {};
    } catch (e) {
      mfUserVars = {};
    }

    var body = script.charCodeAt(0) === 0xfeff ? script.slice(1) : script;
    var _module = { exports: {} };
    // V2 沙箱：无 require / fetch / Buffer / process / TextEncoder / 定时器
    var pluginFn;
    try {
      pluginFn = new Function(
        'module', 'exports', 'console', 'URL',
        '"use strict";\n' + body,
      );
    } catch (e) {
      return G.__xyErr(e);
    }

    try {
      pluginFn.call(_module.exports, _module, _module.exports, G.console, G.URL);
    } catch (e) {
      return G.__xyErr(e);
    }

    var exported = _module.exports;
    var manifest = exported && exported.manifest;
    var handlers = exported && exported.handlers;
    if (!manifest || !handlers) {
      return G.__xyErr(new Error('Baka V2 插件缺少 manifest 或 handlers 导出'));
    }

    var invalid = baka2ValidateManifest(manifest, handlers);
    if (invalid) {
      return G.__xyErr(new Error('Baka V2 manifest 校验失败: ' + invalid));
    }

    var adapter = makeBaka2Adapter(manifest, handlers);
    mfInstance = adapter;

    var userVariables = Array.isArray(manifest.userVariables) ? manifest.userVariables : undefined;
    return JSON.stringify({
      ok: true,
      metadata: {
        platform: manifest.sourceId || manifest.id,
        pluginName: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description || '',
        userVariables: userVariables,
        hints: manifest.hints,
        supportedSearchType: Array.isArray(manifest.supportedSearchType) ? manifest.supportedSearchType : ['music'],
        supportedQualities: Array.isArray(manifest.supportedQualities) ? manifest.supportedQualities : null,
        _availableMethods: adapter.__baka2Methods.slice(),
        _bakaV2: true,
      },
    });
  }

  G.__xyLoadMusicFree = function (script, userVarsJson) {
    // Baka V2 插件（首行精确 '// @baka-provider 2'）走独立加载分支
    if (isBakaV2Script(script)) {
      return baka2LoadScript(script, userVarsJson);
    }
    try {
      mfUserVars = JSON.parse(userVarsJson || '{}') || {};
    } catch (e) {
      mfUserVars = {};
    }

    var _module = { exports: {} };
    var env = makeEnvProxy();
    var _process = {
      platform: 'win32',
      version: '1.0.0',
      env: env,
      ensurePluginInitialized: Promise.resolve(),
    };

    var pluginFn;
    try {
      pluginFn = new Function(
        'module', 'exports', 'require', '__musicfree_require', 'console', 'env', 'process', 'fetch', 'URL',
        '"use strict";\n' + script,
      );
    } catch (e) {
      return G.__xyErr(e);
    }

    try {
      pluginFn.call(
        _module.exports,
        _module,
        _module.exports,
        __xyRequire,
        __xyRequire,
        G.console,
        env,
        _process,
        G.fetch,
        G.URL,
      );
    } catch (e) {
      return G.__xyErr(e);
    }

    var instance = _module.exports && _module.exports.default ? _module.exports.default : _module.exports;

    // animemusic/1 格式：元信息在 instance.meta，统一入口为 instance.call(action, params)。
    // 包装成 musicfree 兼容实例后，后续调用走同一链路。
    var isAnime = !!(instance && instance.format === 'animemusic/1' && typeof instance.call === 'function');
    var animeMeta = isAnime ? (instance.meta || {}) : null;
    var animePlatforms = animeMeta && Array.isArray(animeMeta.platforms) && animeMeta.platforms.length > 0
      ? animeMeta.platforms
      : (animeMeta && animeMeta.platform ? [animeMeta.platform] : null);
    mfInstance = isAnime ? makeAnimeAdapter(instance, animeMeta) : instance;
    // 规范 3.2：am 配置在 call 调用时读，宿主在加载/每次更新变量时 configure 注入
    if (isAnime && typeof mfInstance.configure === 'function') {
      mfInstance.configure(mfUserVars);
    }

    // anime 插件的方法枚举仍基于原始实例（只有 call）：
    // 桌面端 TS 侧靠 availableMethods 区分路由，若把适配器的
    // search/getMediaSource 暴露出去，anime 插件会被误当 musicfree 插件
    // 走通用搜索路径，与 animePluginEngine 双重适配导致搜索异常
    var sourceInstance = mfInstance;
    var availableMethods = [];
    var methodEnumTarget = isAnime ? instance : sourceInstance;
    for (var i = 0; i < MF_ALL_METHOD_NAMES.length; i++) {
      var m = MF_ALL_METHOD_NAMES[i];
      if (typeof methodEnumTarget[m] === 'function') availableMethods.push(m);
    }
    if (isAnime) {
      // 目录/评论/MV 方法由适配器实现，暴露给宿主 catalog 链路路由；
      // search/getMediaSource/getLyric 仍不暴露，避免 anime 被误当
      // musicfree 插件走通用搜索路径（与 TS 侧 animePluginEngine 双重适配）
      for (var ai = 0; ai < ANIME_CATALOG_METHODS.length; ai++) {
        if (availableMethods.indexOf(ANIME_CATALOG_METHODS[ai]) < 0) {
          availableMethods.push(ANIME_CATALOG_METHODS[ai]);
        }
      }
      if (typeof instance.call === 'function' && availableMethods.indexOf('call') < 0) {
        availableMethods.push('call');
      }
    }

    return JSON.stringify({
      ok: true,
      metadata: {
        platform: animeMeta ? (animeMeta.platform || 'all') : instance.platform,
        pluginName: animeMeta ? (animeMeta.name || animeMeta.label || '') : '',
        platforms: animePlatforms,
        version: animeMeta ? (animeMeta.version || '') : instance.version,
        appVersion: instance.appVersion,
        author: animeMeta ? (animeMeta.author || '') : instance.author,
        description: animeMeta ? (animeMeta.description || '') : instance.description,
        srcUrl: instance.srcUrl,
        primaryKey: instance.primaryKey,
        cacheControl: instance.cacheControl,
        supportedSearchType: animeMeta ? ['music'] : instance.supportedSearchType,
        defaultSearchType: animeMeta ? 'music' : instance.defaultSearchType,
        userVariables: sourceInstance.userVariables,
        hints: instance.hints,
        supportedQualities: animeMeta ? (animeMeta.qualities || null) : instance.supportedQualities,
        _availableMethods: availableMethods,
      },
    });
  };

  G.__xySetUserVars = function (userVarsJson) {
    try {
      mfUserVars = JSON.parse(userVarsJson || '{}') || {};
    } catch (e) {
      mfUserVars = {};
    }
    // am 插件：配置走 configure(o) 注入（规范 3.2），不读文件内默认值
    if (mfInstance && mfInstance.__animeRaw
      && typeof mfInstance.__animeRaw.configure === 'function') {
      try { mfInstance.__animeRaw.configure(mfUserVars); } catch (e) { /* 插件自吞 */ }
    }
  };

  G.__xyCallMusicFree = function (method, argsJson) {
    var args;
    try {
      args = JSON.parse(argsJson || '[]') || [];
    } catch (e) {
      args = [];
    }
    if (!mfInstance) {
      return Promise.reject(new Error('插件实例不存在'));
    }
    var fn = mfInstance[method];
    if (typeof fn !== 'function') {
      return Promise.reject(new Error('方法不存在: ' + method));
    }
    return Promise.resolve().then(function () {
      return fn.apply(mfInstance, args);
    });
  };

  // ==================== LX 插件支持 ====================

  var LX_SOURCE_KEYS = ['kw', 'kg', 'tx', 'wy', 'mg', 'xm', 'local'];
  var LX_MUSIC_ACTIONS = ['musicUrl', 'lyric', 'pic'];
  var LX_STANDARD_QUALITIES = [
    '96k', '128k', '192k', '320k', 'flac', 'flac24bit', 'hires',
    'vinyl', 'dolby', 'atmos', 'atmos_plus', 'master',
  ];
  var LX_SUPPORT_QUALITIES = {
    kw: LX_STANDARD_QUALITIES,
    kg: LX_STANDARD_QUALITIES,
    tx: LX_STANDARD_QUALITIES,
    wy: LX_STANDARD_QUALITIES,
    mg: LX_STANDARD_QUALITIES,
    xm: LX_STANDARD_QUALITIES,
    local: [],
  };
  var LX_QUALITY_ALIASES = {
    '96k': 'mgg',
    mgg: 'mgg',
    '128': '128k',
    '128k': '128k',
    '192': '192k',
    '192k': '192k',
    '320': '320k',
    '320k': '320k',
    flac: 'flac',
    sq: 'flac',
    super: 'flac',
    lossless: 'flac',
    flac24: 'flac24bit',
    '24bit': 'flac24bit',
    '24bits': 'flac24bit',
    '24_bit': 'flac24bit',
    flac24bit: 'flac24bit',
    hires: 'hires',
    'hi-res': 'hires',
    hi_res: 'hires',
    hr: 'hires',
    vinyl: 'vinyl',
    dolby: 'dolby',
    atmos: 'atmos',
    atmosplus: 'atmos_plus',
    atmos_plus: 'atmos_plus',
    'atmos+': 'atmos_plus',
    master: 'master',
  };

  function normalizeLxQualityKey(raw) {
    if (typeof raw !== 'string') return null;
    var normalized = raw.trim().toLowerCase().replace(/\s+/g, '').replace(/-/g, '_');
    if (!normalized) return null;
    return LX_QUALITY_ALIASES[normalized] !== undefined ? LX_QUALITY_ALIASES[normalized] : null;
  }

  function qualityKeyToBakaPluginQuality(qualityKey) {
    return qualityKey === 'mgg' ? '96k' : qualityKey;
  }

  function normalizeLxQualitys(raw, allowed) {
    var allowedSet = allowed && allowed.length > 0 ? allowed.slice() : null;
    var result = [];
    var seen = {};
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      var qualityKey = normalizeLxQualityKey(item);
      var quality = qualityKey ? qualityKeyToBakaPluginQuality(qualityKey) : (typeof item === 'string' ? item.trim() : '');
      if (!quality) continue;
      if (allowedSet && allowedSet.indexOf(quality) < 0) continue;
      if (seen[quality]) continue;
      seen[quality] = true;
      result.push(quality);
    }
    return result;
  }

  function normalizeLxSourceInfo(info) {
    var sourceInfo = { sources: {} };
    if (!info || !info.sources || typeof info.sources !== 'object') return sourceInfo;

    for (var i = 0; i < LX_SOURCE_KEYS.length; i++) {
      var source = LX_SOURCE_KEYS[i];
      var userSource = info.sources[source];
      if (!userSource || userSource.type !== 'music') continue;
      sourceInfo.sources[source] = {
        name: typeof userSource.name === 'string' ? userSource.name : undefined,
        type: 'music',
        actions: LX_MUSIC_ACTIONS.filter(function (action) {
          return (Array.isArray(userSource.actions) ? userSource.actions : []).indexOf(action) >= 0;
        }),
        qualitys: normalizeLxQualitys(
          Array.isArray(userSource.qualitys) ? userSource.qualitys : [],
          LX_SUPPORT_QUALITIES[source] || [],
        ),
      };
    }

    for (var key in info.sources) {
      if (!Object.prototype.hasOwnProperty.call(info.sources, key)) continue;
      if (sourceInfo.sources[key]) continue;
      var val = info.sources[key];
      if (!val || val.type !== 'music') continue;
      sourceInfo.sources[key] = {
        name: typeof val.name === 'string' ? val.name : undefined,
        type: 'music',
        actions: LX_MUSIC_ACTIONS.filter(function (action) {
          return (Array.isArray(val.actions) ? val.actions : []).indexOf(action) >= 0;
        }),
        qualitys: normalizeLxQualitys(Array.isArray(val.qualitys) ? val.qualitys : []),
      };
    }

    return sourceInfo;
  }

  var lxRequestHandler = null;

  G.__xySetupLx = function (scriptInfoJson, script) {
    var scriptInfo = {};
    try {
      scriptInfo = JSON.parse(scriptInfoJson || '{}') || {};
    } catch (e) { /* ignore */ }

    var initResolve, initReject;
    var initPromise = new Promise(function (resolve, reject) {
      initResolve = resolve;
      initReject = reject;
    });

    var isInitedApi = false;
    var isShowedUpdateAlert = false;
    var EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
    var eventNames = ['request', 'inited', 'updateAlert'];

    function handleInit(info) {
      if (!info) {
        initReject(new Error('Missing required parameter init info'));
        return;
      }
      try {
        var sourceInfo = normalizeLxSourceInfo(info);
        G.console.log('插件初始化成功, sources: ' + Object.keys(sourceInfo.sources).join(','));
        initResolve(sourceInfo);
      } catch (error) {
        initReject(new Error(error.message));
      }
    }

    function lxNativeRequest(method, url, headers, body, timeout, follow) {
      return nativeRequest(method, url, headers, body, timeout, follow, false).then(function (res) {
        return {
          statusCode: res.status,
          statusMessage: res.status >= 200 && res.status < 300 ? 'OK' : 'Error',
          headers: res.headers,
          body: res.body,
        };
      });
    }

    var lxApi = {
      EVENT_NAMES: EVENT_NAMES,
      request: function (url, options, callback) {
        var method = ((options && options.method) || 'get').toLowerCase();
        G.console.log('HTTP 请求: ' + method + ' ' + url);

        var bodyStr = '';
        var reqHeaders = {};
        var optHeaders = (options && options.headers) || {};
        for (var hk in optHeaders) {
          if (Object.prototype.hasOwnProperty.call(optHeaders, hk)) reqHeaders[hk] = optHeaders[hk];
        }

        if (options && options.body != null) {
          if (typeof options.body === 'string') {
            bodyStr = options.body;
          } else if (typeof options.body === 'object') {
            bodyStr = JSON.stringify(options.body);
            if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) reqHeaders['Content-Type'] = 'application/json';
          }
        } else if (options && options.form != null) {
          if (typeof options.form === 'string') {
            bodyStr = options.form;
          } else if (typeof options.form === 'object') {
            var formParts = [];
            for (var fk in options.form) {
              if (!Object.prototype.hasOwnProperty.call(options.form, fk)) continue;
              var fv = options.form[fk];
              if (fv == null) continue;
              formParts.push(encodeURIComponent(fk) + '=' + encodeURIComponent(String(fv)));
            }
            bodyStr = formParts.join('&');
          }
          if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
        } else if (options && options.formData != null) {
          if (typeof options.formData === 'string') {
            bodyStr = options.formData;
          } else if (typeof options.formData === 'object') {
            var formDataParts = [];
            for (var fdk in options.formData) {
              if (!Object.prototype.hasOwnProperty.call(options.formData, fdk)) continue;
              var fdv = options.formData[fdk];
              if (fdv == null) continue;
              formDataParts.push(encodeURIComponent(fdk) + '=' + encodeURIComponent(String(fdv)));
            }
            bodyStr = formDataParts.join('&');
          }
          if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
        }

        lxNativeRequest(method, url, reqHeaders, bodyStr, options && options.timeout, options && options.follow).then(function (response) {
          try {
            var body = response.body;
            try { body = JSON.parse(response.body); } catch (e) { /* 保持原始字符串 */ }
            var ct = '';
            try { ct = (response.headers && (response.headers['content-type'] || response.headers['Content-Type'])) || ''; } catch (e) {}
            G.console.log('HTTP 响应: ' + response.statusCode + ' ' + ct + ' ' + String(response.body).substring(0, 240));
            callback(null, {
              statusCode: response.statusCode,
              statusMessage: response.statusMessage,
              headers: response.headers,
              bytes: response.body.length,
              raw: response.body,
              body: body,
            }, body);
          } catch (err) {
            if (!isInitedApi) {
              G.console.error('request 回调异常: ' + (err && err.message));
              initReject(new Error((err && err.message) || 'request callback error'));
            }
          }
        }, function (err) {
          try { G.console.error('HTTP 请求失败: ' + ((err && err.message) || String(err))); } catch (e2) { /* ignore */ }
          try { callback(err, null, null); } catch (e) { /* ignore */ }
        });
        return function () { /* cancel noop */ };
      },
      // httpFetch：洛雪官方插件的 Promise 风格 HTTP API（httpFetch(url, options)
      // => Promise<{ body, statusCode, headers }>，body 自动 JSON 解析；网络
      // 失败时 reject——插件常以 Promise.any 做多源竞速，依赖 reject 语义）。
      // 复用 request 的完整桥接与响应解析，零重复实现。
      httpFetch: function (url, options) {
        return new Promise(function (resolve, reject) {
          lxApi.request(url, options || {}, function (err, resp) {
            if (err) reject(err);
            else resolve(resp);
          });
        });
      },
      send: function (eventName, data) {
        return new Promise(function (resolve, reject) {
          if (eventNames.indexOf(eventName) < 0) {
            reject(new Error('The event is not supported: ' + eventName));
            return;
          }
          if (eventName === EVENT_NAMES.inited) {
            if (isInitedApi) {
              reject(new Error('Script is inited'));
              return;
            }
            isInitedApi = true;
            handleInit(data);
            resolve(undefined);
          } else if (eventName === EVENT_NAMES.updateAlert) {
            // 对齐 lx-music-desktop：插件自报更新（updateAlert），载荷 { log, updateUrl }。
            // 每次脚本运行仅允许一次；log 必填且超长截断，updateUrl 非法则丢弃。
            // 校验通过后经原生桥进入待处理队列，随 load/call 结果送达宿主前端。
            if (isShowedUpdateAlert) {
              reject(new Error('The update alert can only be called once.'));
              return;
            }
            if (!data || typeof data !== 'object' || !data.log || typeof data.log !== 'string') {
              reject(new Error('log is required.'));
              return;
            }
            isShowedUpdateAlert = true;
            try {
              var updatePayload = { log: data.log };
              if (typeof data.updateUrl === 'string' && /^https?:\/\/\S+$/.test(data.updateUrl)) {
                updatePayload.updateUrl = data.updateUrl;
              }
              if (updatePayload.log.length > 1024) {
                updatePayload.log = updatePayload.log.substring(0, 1024) + '...';
              }
              G.__xyNativeUpdateAlert(JSON.stringify(updatePayload));
              G.console.log('[updateAlert] ' + updatePayload.log.substring(0, 200));
            } catch (e) { /* ignore */ }
            resolve(undefined);
          } else {
            reject(new Error('Unknown event name: ' + eventName));
          }
        });
      },
      on: function (eventName, handler) {
        if (eventNames.indexOf(eventName) < 0) {
          return Promise.reject(new Error('The event is not supported: ' + eventName));
        }
        if (eventName === EVENT_NAMES.request) {
          lxRequestHandler = handler;
        }
        return Promise.resolve();
      },
      utils: {
        crypto: {
          aesEncrypt: function (buffer, mode, key, iv) {
            var CryptoJs = getCryptoJs();
            var B = getBuffer();
            var encrypted = CryptoJs.AES.encrypt(buffer, key, { iv: iv, mode: CryptoJs[mode] });
            return B.from(encrypted.toString(), 'base64');
          },
          rsaEncrypt: function (buffer) {
            return buffer;
          },
          randomBytes: function (size) {
            return randomBytesU8(size);
          },
          md5: function (str) {
            var CryptoJs = getCryptoJs();
            return CryptoJs.MD5(str).toString();
          },
        },
        buffer: {
          from: function () {
            var B = getBuffer();
            return B.from.apply(B, arguments);
          },
          bufToString: function (buf, format) {
            var B = getBuffer();
            return B.from(buf, 'binary').toString(format);
          },
        },
        zlib: {
          inflate: function (buf) {
            return Promise.resolve().then(function () {
              try {
                return nativeInflate('auto', buf);
              } catch (e) {
                G.console.warn('zlib.inflate 解压失败: ' + e);
                return buf;
              }
            });
          },
          inflateSync: function (buf) {
            try {
              return nativeInflate('auto', buf);
            } catch (e) {
              G.console.warn('zlib.inflateSync 解压失败: ' + e);
              return buf;
            }
          },
          deflate: function (data) {
            return Promise.resolve().then(function () {
              try {
                return nativeDeflate('zlib', data);
              } catch (e) {
                G.console.warn('zlib.deflate 压缩失败: ' + e);
                return data;
              }
            });
          },
        },
      },
      currentScriptInfo: {
        name: scriptInfo.name,
        description: scriptInfo.description,
        version: scriptInfo.version,
        author: scriptInfo.author,
        homepage: scriptInfo.homepage,
        rawScript: script,
      },
      version: '2.0.0',
      env: 'desktop',
    };

    // 设置 globalThis.lx 与 Node 全局模拟
    G.lx = lxApi;
    // 星海等插件把 httpFetch 当裸全局调用（未从 lx 解构），需同步挂到沙箱全局。
    G.httpFetch = lxApi.httpFetch;
    G.process = lxProcess;
    G.require = lxRequire;
    if (!G.Buffer) G.Buffer = getBuffer();
    if (!G.CryptoJs) G.CryptoJs = getCryptoJs();
    if (!G.CryptoJS) G.CryptoJS = getCryptoJs();
    G.SCRIPT_MD5 = getCryptoJs().MD5(script).toString();

    // 初始化结果 promise：Rust 侧 await globalThis.__xyLxInitPromise
    G.__xyLxInitPromise = initPromise.then(function (info) {
      return JSON.stringify({ ok: true, initInfo: info });
    }, function (e) {
      throw JSON.stringify({ ok: false, error: (e && e.message) ? String(e.message) : String(e) });
    });

    try {
      var pluginFn = new Function(
        'lx', 'Buffer', 'CryptoJs', 'CryptoJS', 'window', 'self', 'global', 'process', 'require',
        '"use strict";\n' + script,
      );
      pluginFn(G.lx, G.Buffer, G.CryptoJs, G.CryptoJS, G, G, G, G.process, G.require);
      G.console.log('脚本模块加载完成(无同步异常)');
      return null;
    } catch (e) {
      G.console.error('脚本模块加载异常: ' + (e && e.message));
      if (!isInitedApi) {
        return JSON.stringify({ ok: false, error: (e && e.message) || 'module import error' });
      }
      return null;
    }
  };

  G.__xyLxRequest = function (requestDataJson) {
    var data;
    try {
      data = JSON.parse(requestDataJson || '{}') || {};
    } catch (e) {
      data = {};
    }
    if (!lxRequestHandler) {
      return Promise.reject(new Error('LX 插件未注册 request 处理器'));
    }
    return Promise.resolve().then(function () {
      return lxRequestHandler(data);
    }).then(function (result) {
      var preview = typeof result === 'string'
        ? result.substring(0, 100)
        : (result === null ? 'null' : String(JSON.stringify(result)).substring(0, 100));
      G.console.log('LX request(action=' + (data && data.action) + ') 返回: type=' + typeof result +
        ' len=' + (typeof result === 'string' ? result.length : 'n/a') + ' preview=' + preview);
      return result;
    }, function (e) {
      // 诊断：输出堆栈（含插件脚本行号），定位插件内部 "not a function" 等错误
      try {
        G.console.error('LX request(action=' + (data && data.action) + ') 堆栈: ' +
          ((e && e.stack) ? String(e.stack) : String((e && e.message) || e)));
      } catch (e2) { /* ignore */ }
      throw e;
    });
  };
})();
