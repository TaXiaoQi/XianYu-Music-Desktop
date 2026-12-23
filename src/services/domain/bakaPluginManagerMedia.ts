import { normalizeQualityKey } from './qualityLadder';
import type {
  PluginSource,
  PluginSearchResult,
  PluginMusicInfo,
  QualityKey,
  OnlineQualityFallbackBehavior,
} from '../../types';
import { QUALITY_META, ALL_QUALITY_KEYS, resolveOnlinePlayQuality } from '../../types';
import { resolveOnlinePlayQualityViaCore } from '../tauri/coreMusicApi';
import { asRawRecord, pluginErrorText, setLastPluginError, type PluginRawItem } from './pluginRawData';
import { BakaPluginCore } from './bakaPluginManagerCore';
import {
  log,
  adaptMediaItemForPluginQualityCoreFirst,
  buildMediaSourceCacheKey,
  cleanKugouPluginUrlCoreFirst,
  detectLyricFormatCoreFirst,
  extractOnlySupportedQualityCoreFirst,
  MEDIA_SOURCE_CACHE_TTL_MS,
  clonePluginMusicInfo,
  firstHeaderMap,
  firstStringField,
  getMediaItemStableId,
  inferActualQualityFromMediaUrlCoreFirst,
  isFatalMediaSourceErrorCoreFirst,
  isKugouLikeSource,
  isLikelyKugouProxyApiUrlCoreFirst,
  isNeteaseLikeSource,
  isNeteaseOuterUrl,
  newToLegacyQualityMap,
  normalizeSupportedQualitiesCoreFirst,
  probeKugouProxyCandidate,
  probeNeteaseOuterUrl,
  type BakaComment,
  type BakaCommentResult,
  type BakaLyricFormat,
} from './bakaPluginManagerBase';
import { buildPluginLyricsRawCoreFirst, decryptPluginLyricText, pluginLyricLooksEncrypted } from './pluginLyricsBuilder';
import { clearLastSandboxError, getLastSandboxError } from './pluginSandboxManager';
import {
  resetMediaItem,
  extractCoverUrl,
  extractDurationMs,
  qualityKeyToPluginString,
} from './pluginResultMappers';
import { isSongLevelError } from './lxPluginEngine';
import { normalizeMediaRequestHeaders, sanitizeMediaUrl } from '../../utils/mediaUrl';
import { pluginApi } from '../tauri/pluginApi';
import { isQqMusicPluginSource, isQqTrialMediaUrl, qqHostResolveMediaUrl } from './qqHostSearchFallback';
import { errorText } from '../tauri/invoke';

export class BakaPluginMedia extends BakaPluginCore {
  // ==================== 播放 URL 获取（核心方法）====================

  async getMediaSource(
    source: PluginSource,
    item: PluginSearchResult,
    quality: QualityKey | 'standard' | 'high' | 'lossless' = '320k',
    fallbackBehavior: OnlineQualityFallbackBehavior = 'lower',
    availableQualities: QualityKey[] | null = null,
  ): Promise<PluginMusicInfo | null> {
    const musicItem = item.rawData
      ? resetMediaItem(item.rawData, source.name)
      : resetMediaItem(item, source.name);
    const cacheKey = buildMediaSourceCacheKey(source, item, musicItem, quality, fallbackBehavior, availableQualities);
    const now = Date.now();
    const isKugou = isKugouLikeSource(source, musicItem);
    const isNetease = isNeteaseLikeSource(source, musicItem);
    const cached = this._mediaSourceCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      const cachedValue = clonePluginMusicInfo(cached.value);
      if (isKugou && cachedValue.url && await isLikelyKugouProxyApiUrlCoreFirst(cachedValue.url)) {
        const probe = await probeKugouProxyCandidate(cachedValue.url, cachedValue.headers || {});
        if (probe.playable) {
          log(`[getMediaSource] 命中短时缓存: ${source.name}, id=${getMediaItemStableId(item, musicItem)}, quality=${quality}`);
          return cachedValue;
        }
        log(`[getMediaSource] 短时缓存中的酷狗代理URL已失效，删除缓存并重新解析: ${probe.reason || cachedValue.url}`);
        this._mediaSourceCache.delete(cacheKey);
      } else if (isNetease && cachedValue.url && isNeteaseOuterUrl(cachedValue.url)) {
        const probe = await probeNeteaseOuterUrl(cachedValue.url);
        if (probe.playable) {
          log(`[getMediaSource] 命中短时缓存: ${source.name}, id=${getMediaItemStableId(item, musicItem)}, quality=${quality}`);
          return cachedValue;
        }
        log(`[getMediaSource] 短时缓存中的网易云外链不可用，删除缓存并重新解析: ${probe.reason || cachedValue.url}`);
        this._mediaSourceCache.delete(cacheKey);
      } else {
        log(`[getMediaSource] 命中短时缓存: ${source.name}, id=${getMediaItemStableId(item, musicItem)}, quality=${quality}`);
        return cachedValue;
      }
    }
    if (cached) {
      this._mediaSourceCache.delete(cacheKey);
    }

    const pending = this._mediaSourcePending.get(cacheKey);
    if (pending) {
      log(`[getMediaSource] 复用进行中的直链解析: ${source.name}, id=${getMediaItemStableId(item, musicItem)}, quality=${quality}`);
      const value = await pending;
      return value ? clonePluginMusicInfo(value) : null;
    }

    const pendingPromise = this._getMediaSourceUncached(source, item, quality, fallbackBehavior, availableQualities)
      .then((value) => {
        if (value?.url) {
          this._mediaSourceCache.set(cacheKey, {
            expiresAt: Date.now() + MEDIA_SOURCE_CACHE_TTL_MS,
            value: clonePluginMusicInfo(value),
          });
        }
        return value;
      })
      .finally(() => {
        this._mediaSourcePending.delete(cacheKey);
      });
    this._mediaSourcePending.set(cacheKey, pendingPromise);
    const value = await pendingPromise;
    return value ? clonePluginMusicInfo(value) : null;
  }

  protected async _getMediaSourceUncached(
    source: PluginSource,
    item: PluginSearchResult,
    quality: QualityKey | 'standard' | 'high' | 'lossless' = '320k',
    fallbackBehavior: OnlineQualityFallbackBehavior = 'lower',
    availableQualities: QualityKey[] | null = null,
  ): Promise<PluginMusicInfo | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    if (typeof inst.getMediaSource !== 'function') {
      log(`[${source.name}] 无 getMediaSource 函数`);
      return null;
    }

    const musicItem = item.rawData
      ? resetMediaItem(item.rawData, source.name)
      : resetMediaItem(item, source.name);

    const isQualityKey = (q: string): q is QualityKey => q in QUALITY_META;

    const tryPairs: Array<{ pluginQ: string; qualityKey: QualityKey }> = [];
    const declaredAvailableQualities = await normalizeSupportedQualitiesCoreFirst(inst.supportedQualities);
    const effectiveAvailableQualities = availableQualities?.length ? availableQualities : declaredAvailableQualities;

    if (isQualityKey(quality) && effectiveAvailableQualities && effectiveAvailableQualities.length > 0) {
      // Core 单点候选序列优先（语义一致子域），宿主不可用/子域外回退 TS 实现。
      const resolvedKeys = await resolveOnlinePlayQualityViaCore<QualityKey>(quality, effectiveAvailableQualities, fallbackBehavior)
        ?? resolveOnlinePlayQuality(quality, effectiveAvailableQualities, fallbackBehavior);
      for (const q of resolvedKeys) {
        tryPairs.push({ pluginQ: qualityKeyToPluginString(q), qualityKey: q });
      }
    } else if (isQualityKey(quality)) {
      if (fallbackBehavior === 'pause') {
        tryPairs.push({ pluginQ: qualityKeyToPluginString(quality), qualityKey: quality });
      } else {
        tryPairs.push({ pluginQ: qualityKeyToPluginString(quality), qualityKey: quality });
        const baseIdx = ALL_QUALITY_KEYS.indexOf(quality);
        if (baseIdx !== -1) {
          const adjacentQ = fallbackBehavior === 'higher'
            ? ALL_QUALITY_KEYS[baseIdx + 1]
            : ALL_QUALITY_KEYS[baseIdx - 1];
          if (adjacentQ) tryPairs.push({ pluginQ: qualityKeyToPluginString(adjacentQ), qualityKey: adjacentQ });
        }
      }
    } else {
      tryPairs.push({ pluginQ: quality, qualityKey: '320k' });
    }

    log(`[getMediaSource] 调用 ${source.name}, id=${musicItem.id}, platform=${musicItem.platform}, tryQualities=${JSON.stringify(tryPairs.map(p => p.pluginQ))}`);
    setLastPluginError('');

    let result: PluginRawItem | null = null;
    let lastError: unknown = null;
    let successPairIdx = -1;
    let songLevelErrorDetected = false;
    let nextPairIdxOverride: number | null = null;
    const attemptedPluginQualities = new Set<string>();
    const isKugou = isKugouLikeSource(source, musicItem);
    const isNetease = isNeteaseLikeSource(source, musicItem);
    const neteaseOuterUrlProbes = new Map<string, { playable: boolean; reason?: string }>();
    const shouldAcceptMediaResult = async (candidate: PluginRawItem | null, pairIdx: number, qualityLabel: string): Promise<boolean> => {
      if (!candidate) return false;
      const candidateRawUrl = typeof candidate.url === 'string' ? candidate.url : '';
      if (!candidateRawUrl) return false;

      const candidateUrl = isKugou ? await cleanKugouPluginUrlCoreFirst(candidateRawUrl) : sanitizeMediaUrl(candidateRawUrl);
      if (!isKugou && await isQqTrialMediaUrl(candidateUrl)) {
        lastError = new Error('该音源仅能获取 60 秒试听');
        log(`[getMediaSource] quality=${qualityLabel} 返回 QQ 试听链(RS02)，拒绝并继续: ${candidateUrl.substring(0, 80)}`);
        return false;
      }
      if (isNetease && candidateUrl && isNeteaseOuterUrl(candidateUrl)) {
        let probe = neteaseOuterUrlProbes.get(candidateUrl);
        if (!probe) {
          probe = await probeNeteaseOuterUrl(candidateUrl);
          neteaseOuterUrlProbes.set(candidateUrl, probe);
        }
        if (!probe.playable) {
          lastError = new Error(`该音源无法提供此歌曲（${probe.reason || '外链不可用'}）`);
          log(`[getMediaSource] quality=${qualityLabel} 网易云外链不可用，拒绝并继续: ${probe.reason || candidateUrl.substring(0, 80)}`);
          return false;
        }
      }
      if (isKugou && candidateUrl && await isLikelyKugouProxyApiUrlCoreFirst(candidateUrl)) {
        const candidateHeaders = normalizeMediaRequestHeaders(
          candidateUrl,
          firstHeaderMap(candidate.headers, candidate.header, candidate.requestHeaders),
        ) || {};
        const probe = await probeKugouProxyCandidate(candidateUrl, candidateHeaders);
        if (!probe.playable) {
          lastError = new Error(probe.reason || '代理接口未返回可播放地址');
          log(`[getMediaSource] quality=${qualityLabel} 返回的代理URL不可播放，继续下一档: ${probe.reason || candidateUrl}`);
          return false;
        }
      }

      successPairIdx = pairIdx;
      return true;
    };

    for (let pairIdx = 0; pairIdx < tryPairs.length; pairIdx++) {
      const q = tryPairs[pairIdx].pluginQ;
      const attemptMusicItem = await adaptMediaItemForPluginQualityCoreFirst(source, musicItem, tryPairs[pairIdx].qualityKey);
      if (attemptedPluginQualities.has(q)) {
        log(`[getMediaSource] quality=${q} 已尝试过，跳过重复调用`);
        result = null;
        continue;
      }
      attemptedPluginQualities.add(q);

      try {
        clearLastSandboxError();
        result = asRawRecord(await inst.getMediaSource(attemptMusicItem, q)) as PluginRawItem | null;
        if (result?.url) {
          if (await shouldAcceptMediaResult(result, pairIdx, q)) {
            break;
          }
          result = null;
        }

        const sandboxErr = getLastSandboxError();
        if (!result?.url && sandboxErr && await isFatalMediaSourceErrorCoreFirst(sandboxErr)) {
          log(`[getMediaSource] 沙箱日志检测到致命错误，跳过剩余音质: ${sandboxErr}`);
          songLevelErrorDetected = true;
          break;
        }

        const legacyQ = fallbackBehavior === 'pause' ? undefined : newToLegacyQualityMap[q];
        if (!result?.url && legacyQ && legacyQ !== q) {
          if (attemptedPluginQualities.has(legacyQ)) {
            log(`[getMediaSource] legacy quality=${legacyQ} 已尝试过，跳过重复回退`);
          } else {
            attemptedPluginQualities.add(legacyQ);
            log(`[getMediaSource] quality=${q} 无结果，回退到旧键: ${legacyQ}`);
            clearLastSandboxError();
            result = asRawRecord(await inst.getMediaSource(attemptMusicItem, legacyQ)) as PluginRawItem | null;
            if (result?.url) {
              if (await shouldAcceptMediaResult(result, pairIdx, legacyQ)) {
                break;
              }
              result = null;
            }
            const legacySandboxErr = getLastSandboxError();
            if (!result?.url && legacySandboxErr && await isFatalMediaSourceErrorCoreFirst(legacySandboxErr)) {
              log(`[getMediaSource] 沙箱日志检测到致命错误(legacy)，跳过剩余音质: ${legacySandboxErr}`);
              songLevelErrorDetected = true;
              break;
            }
          }
        }
      } catch (e: unknown) {
        lastError = e;
        const errMsg = pluginErrorText(e ?? '');
        log(`[getMediaSource] quality=${q} 异常: ${errMsg}`);
        if (await isSongLevelError(errMsg) || await isFatalMediaSourceErrorCoreFirst(errMsg)) {
          log(`[getMediaSource] 歌曲级/致命错误，跳过剩余音质: ${errMsg}`);
          songLevelErrorDetected = true;
          break;
        }
        const onlySupportedQuality = fallbackBehavior === 'pause' ? undefined : await extractOnlySupportedQualityCoreFirst(errMsg);
        if (onlySupportedQuality) {
          let targetIdx = tryPairs.findIndex(pair => pair.qualityKey === onlySupportedQuality);
          if (targetIdx < 0) {
            targetIdx = tryPairs.length;
            tryPairs.push({
              pluginQ: qualityKeyToPluginString(onlySupportedQuality),
              qualityKey: onlySupportedQuality,
            });
          }
          if (targetIdx >= 0 && targetIdx !== pairIdx) {
            log(`[getMediaSource] 插件提示仅支持 ${onlySupportedQuality}，跳过中间音质直接尝试`);
            nextPairIdxOverride = targetIdx;
          } else {
            log(`[getMediaSource] 插件声明当前仅支持 ${onlySupportedQuality} 但仍失败，停止重复重试`);
          }
        }
      }
      if (songLevelErrorDetected) break;
      if (nextPairIdxOverride !== null) {
        pairIdx = nextPairIdxOverride - 1;
        nextPairIdxOverride = null;
        result = null;
        continue;
      }
      if (result?.url) break;
      log(`[getMediaSource] quality=${q} 未返回有效URL，尝试下一档`);
      result = null;
    }

    if (!result) {
      // QQ 系插件后端挂掉时（musicUrl 全档 E_API_500），宿主用 song_id 走签名
      // vkey 接口直接取免费档直链，保证能播；失败再走原有换源逻辑。
      if (isQqMusicPluginSource(source, item.platform)) {
        const hostMedia = await qqHostResolveMediaUrl({
          id: musicItem.id,
          songmid: typeof musicItem.songmid === 'number' ? String(musicItem.songmid) : musicItem.songmid,
          mediaMid: musicItem.media_mid || musicItem.strMediaMid || musicItem.str_media_mid,
          quality,
        }).catch(() => null);
        if (hostMedia) {
          log(`[getMediaSource] ${source.name} 插件取链失败，宿主 QQ 兜底成功: quality=${hostMedia.quality}, url=${hostMedia.url.substring(0, 100)}`);
          return {
            url: hostMedia.url,
            headers: {},
            actualQuality: hostMedia.quality as QualityKey,
          };
        }
      }
      const errMsg = lastError ? `异常: ${pluginErrorText(lastError)}` : '返回null';
      log(`[getMediaSource] ${source.name} 失败: ${errMsg}`);
      setLastPluginError(`[${source.name}] ${errMsg}`);
      return null;
    }

    const rawUrl = typeof result.url === 'string' ? result.url : '';

    let url: string;
    if (isKugou) {
      url = await cleanKugouPluginUrlCoreFirst(rawUrl);
      if (!url || !/^https?:\/\//.test(url)) {
        console.warn('[BakaPluginManager] 酷狗专用清洗失败，回退到通用 sanitizeMediaUrl');
        url = sanitizeMediaUrl(rawUrl);
      }
    } else {
      url = sanitizeMediaUrl(rawUrl);
    }

    if (url && !url.startsWith('http://') && !url.startsWith('https://')) {
      const idx1 = rawUrl.indexOf('https://');
      const idx2 = rawUrl.indexOf('http://');
      const idx = idx1 >= 0 ? idx1 : idx2;
      if (idx >= 0) {
        console.warn('[BakaPluginManager] 通用清洗未生效，indexOf 兜底提取:', {
          sanitized: url.slice(0, 120),
          firstChars: rawUrl.slice(0, 5).split('').map((c: string) => '0x' + c.charCodeAt(0).toString(16)).join(','),
          lastChars: rawUrl.slice(-5).split('').map((c: string) => '0x' + c.charCodeAt(0).toString(16)).join(','),
        });
        url = rawUrl.substring(idx);
        while (url.length > 0) {
          const c = url.charCodeAt(url.length - 1);
          if (c === 0x2c || c === 0x3b || c === 0x60 || c === 0x27 || c === 0x22 || c <= 0x20) {
            url = url.substring(0, url.length - 1);
          } else break;
        }
      }
    }
    const headers = normalizeMediaRequestHeaders(
      url,
      firstHeaderMap(result.headers, result.header, result.requestHeaders),
    ) || {};
    const ekey = firstStringField(result, ['ekey', 'eKey', 'encryptKey', 'encryptionKey', 'qmcKey', 'qmc2Key']);
    const cek = firstStringField(result, ['cek', 'cKey', 'contentKey', 'decryptKey', 'decryptionKey', 'cencKey']);
    const mainLyricRaw = result.lyric || result.rawLrc || result.lrc || '';
    // Baka 系 crypt:1 返回未解密 QRC/e-lrc hex 密文（主文/译文同批加密）——
    // 调后端解密复用（三端同一能力），解密产物走逐字管线；失败置空走「无歌词」
    let lyric = mainLyricRaw;
    let tlyric = result.tlyric || result.translation || '';
    let qrc = result.qrc || '';
    if (pluginLyricLooksEncrypted(mainLyricRaw)) {
      const decrypted = await decryptPluginLyricText(mainLyricRaw);
      if (decrypted) {
        qrc = decrypted;
        lyric = '';
        if (tlyric && pluginLyricLooksEncrypted(tlyric)) {
          tlyric = (await decryptPluginLyricText(tlyric)) ?? '';
        }
      } else {
        lyric = '';
        tlyric = '';
      }
    }
    const ttml = result.ttml || '';
    // am 等插件作者统一把逐字/逐行都转成 lrc 返回：词级尖括号时间戳直接嵌在
    // lyric 里，无独立 lxlyric 字段。与移动端 fallback 语义对齐：
    // lxlyric 为空且 lyric 含词级时间戳时，lyric 即逐字内容
    const lxlyric = result.lxlyric
      || (/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/.test(lyric) ? lyric : '');
    const yrc = result.yrc || '';
    const eslrc = result.eslrc || '';
    const coverUrl = await extractCoverUrl(result) || result.coverUrl || result.artwork || '';

    if (!url) {
      log(`[getMediaSource] ${source.name} 返回空URL, result=${JSON.stringify(result)?.substring(0, 200)}`);
      setLastPluginError(`[${source.name}] 返回空URL`);
      return null;
    }
    if (rawUrl && rawUrl !== url) {
      log(`[getMediaSource] 已清洗异常URL: ${rawUrl.substring(0, 120)} -> ${url.substring(0, 120)}`);
    }

    const requestedSuccessQuality = successPairIdx >= 0 ? tryPairs[successPairIdx].qualityKey : undefined;
    const resultQuality = normalizeQualityKey(result.quality);
    const actualQuality = resultQuality ?? await inferActualQualityFromMediaUrlCoreFirst(url, requestedSuccessQuality);
    const lyricsRaw = (ttml || lyric || tlyric || lxlyric || yrc || qrc || eslrc)
      ? await buildPluginLyricsRawCoreFirst({ ttml, lyric, tlyric, lxlyric, yrc, qrc, eslrc })
      : '';

    const headerKeys = Object.keys(headers);
    log(`[getMediaSource] 成功: url=${url.substring(0, 100)}, headers=[${headerKeys.join(',')}], ekey=${ekey ? '有' : '无'}, cek=${cek ? '有' : '无'}, lyricLen=${lyric.length}, ttmlLen=${ttml.length}, actualQuality=${actualQuality}`);
    return {
      url,
      headers,
      ekey: ekey || undefined,
      cek: cek || undefined,
      lyric,
      ttml: ttml || undefined,
      tlyric,
      lxlyric,
      yrc,
      qrc,
      eslrc,
      lyricsRaw,
      coverUrl,
      actualQuality,
    };
  }

  // ==================== 歌词获取 ====================

  async getLyric(
    source: PluginSource,
    item: PluginSearchResult,
  ): Promise<{ lyric: string; tlyric?: string; lxlyric?: string; yrc?: string; qrc?: string; eslrc?: string; ttml?: string; lyricsRaw?: string; format?: BakaLyricFormat } | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.getLyric !== 'function') {
        log(`[getLyric] ${source.name} 插件未实现 getLyric 方法`);
        return null;
      }

      const musicItem = item.rawData
        ? resetMediaItem(item.rawData, source.name)
        : resetMediaItem(item, source.name);

      const lrcValue = (await inst.getLyric(musicItem)?.catch((e: unknown) => {
        log(`[getLyric] ${source.name} 调用异常: ${pluginErrorText(e)}`);
        return null;
      })) || null;

      const lrcSource = asRawRecord(lrcValue) as PluginRawItem | null;
      if (!lrcSource) {
        log(`[getLyric] ${source.name} 返回空结果`);
        return null;
      }

      const mainLrcRaw = lrcSource.rawLrc || lrcSource.lyric || lrcSource.lrc || '';
      // Baka 系 crypt:1 返回未解密 QRC/e-lrc hex 密文（主文/译文/罗马音同批
      // 加密）——调后端解密复用（三端同一能力），解密产物走逐字管线；失败置空
      let rawLrc = mainLrcRaw;
      let translation = lrcSource.translation || lrcSource.tlyric || lrcSource.translateLyric || '';
      let romanization = lrcSource.romanization || lrcSource.rlyric || '';
      let qrc = lrcSource.qrc || '';
      if (pluginLyricLooksEncrypted(mainLrcRaw)) {
        const decrypted = await decryptPluginLyricText(mainLrcRaw);
        if (decrypted) {
          qrc = decrypted;
          rawLrc = '';
          log(`[getLyric] ${source.name} 密文歌词已解密 len=${decrypted.length}`);
        } else {
          rawLrc = '';
          log(`[getLyric] ${source.name} 密文歌词解密失败，置空`);
        }
        if (translation && pluginLyricLooksEncrypted(translation)) {
          translation = (await decryptPluginLyricText(translation)) ?? '';
        }
        if (romanization && pluginLyricLooksEncrypted(romanization)) {
          romanization = (await decryptPluginLyricText(romanization)) ?? '';
        }
      }
      const ttml = lrcSource.ttml || '';
      // 同 getMediaSource：lxlyric 为空且 lyric 内嵌词级时间戳时，lyric 即逐字内容
      const lxlyric = lrcSource.lxlyric
        || (/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/.test(rawLrc) ? rawLrc : '');
      const yrc = lrcSource.yrc || '';
      const eslrc = lrcSource.eslrc || '';

      log(`[getLyric] ${source.name} 原始返回字段: keys=[${Object.keys(lrcSource).join(',')}], format=${lrcSource.format ?? '(none)'}, rawLrcLen=${rawLrc.length}, ttmlLen=${ttml.length}, lxlyricLen=${lxlyric.length}, yrcLen=${yrc.length}, qrcLen=${qrc.length}, eslrcLen=${eslrc.length}`);
      if (rawLrc) log(`[getLyric] rawLrc 预览: ${rawLrc.substring(0, 200)}`);
      if (ttml) log(`[getLyric] ttml 预览: ${ttml.substring(0, 200)}`);
      if (lxlyric) log(`[getLyric] lxlyric 预览: ${lxlyric.substring(0, 200)}`);
      if (yrc) log(`[getLyric] yrc 预览: ${yrc.substring(0, 200)}`);
      if (qrc) log(`[getLyric] qrc 预览: ${qrc.substring(0, 200)}`);
      if (eslrc) log(`[getLyric] eslrc 预览: ${eslrc.substring(0, 200)}`);

      let format: BakaLyricFormat | undefined;
      if (lrcSource.format) {
        format = lrcSource.format as BakaLyricFormat;
      } else if (ttml) {
        format = 'ttml';
      } else if (yrc) {
        format = 'yrc';
      } else if (qrc) {
        format = 'qrc';
      } else if (eslrc) {
        format = 'eslrc';
      } else if (lxlyric) {
        format = 'lrc-a2';
      } else if (rawLrc) {
        format = await detectLyricFormatCoreFirst(rawLrc);
      }

      if (!rawLrc && !ttml && !lxlyric && !yrc && !qrc && !eslrc) {
        log(`[getLyric] ${source.name} rawLrc 为空, lrcSource keys: ${Object.keys(lrcSource).join(',')}`);
        return null;
      }

      const lyricsRaw = await buildPluginLyricsRawCoreFirst({
        ttml,
        lyric: rawLrc,
        tlyric: translation,
        rlyric: romanization,
        lxlyric,
        yrc,
        qrc,
        eslrc,
      });
      log(`[getLyric] ${source.name} 成功, rawLrc长度=${rawLrc.length}, ttml长度=${ttml.length}, lxlyric长度=${lxlyric.length}, yrc长度=${yrc.length}, qrc长度=${qrc.length}, format=${format}`);
      return { lyric: rawLrc, tlyric: translation, lxlyric, yrc, qrc, eslrc, ttml, lyricsRaw, format };
    } catch (e) {
      log(`获取歌词失败: ${source.name} ${errorText(e)}`);
      return null;
    }
  }

  // ==================== 评论获取 ====================

  async getMusicComments(
    source: PluginSource,
    item: PluginSearchResult,
    page: number = 1,
  ): Promise<BakaCommentResult | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.getMusicComments !== 'function') {
        log(`[getMusicComments] ${source.name} 插件未实现 getMusicComments 方法`);
        return null;
      }

      const musicItem = item.rawData
        ? resetMediaItem(item.rawData, source.name)
        : resetMediaItem(item, source.name);

      const result = (await inst.getMusicComments(musicItem, page)?.catch((e: unknown) => {
        log(`[getMusicComments] ${source.name} 调用异常: ${pluginErrorText(e)}`);
        return null;
      })) || null;

      if (!result) return null;

      const resultRecord = asRawRecord(result);
      const rawComments = resultRecord?.data;
      const comments: BakaComment[] = Array.isArray(rawComments)
        ? rawComments as BakaComment[]
        : (Array.isArray(result) ? result as BakaComment[] : []);
      const isEnd = (typeof resultRecord?.isEnd === 'boolean' ? resultRecord.isEnd : undefined) ?? (comments.length === 0);

      log(`[getMusicComments] ${source.name} 成功, 获取 ${comments.length} 条评论, isEnd=${isEnd}`);
      return { isEnd, data: comments };
    } catch (e) {
      log(`获取评论失败: ${source.name} ${errorText(e)}`);
      return null;
    }
  }

  // ==================== 获取封面 ====================

  async getCover(source: PluginSource, item: PluginSearchResult): Promise<string | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    const rawRecord = asRawRecord(item.rawData);
    const rawAl = asRawRecord(rawRecord?.al);
    const neteaseSource =
      (source.sources && source.sources.includes('wy')) ||
      /网易云|netease/i.test(source.name || '') ||
      !!rawAl?.id ||
      !!rawAl?.picId_str ||
      !!rawAl?.pic;
    const tryNeteaseAlbumCover = async (): Promise<string | null> => {
      if (!neteaseSource) return null;
      const rawAlbum = asRawRecord(rawRecord?.album);
      const albumId = rawAl?.id ?? rawAlbum?.id ?? rawRecord?.albumId;
      const songmid = String(item.platformId || item.id || rawRecord?.id || rawRecord?.songmid || '');
      if (!albumId || !songmid) return null;
      try {
        const cover = await pluginApi.getLxCover({
          songmid,
          source: 'wy',
          albumId: String(albumId),
          name: item.title,
          singer: item.artist,
          albumName: item.album,
        });
        return (cover && String(cover).replace(/^http:\/\//i, 'https://')) || null;
      } catch {
        return null;
      }
    };

    try {
      if (typeof inst.getMusicInfo === 'function') {
        const musicItem = item.rawData
          ? resetMediaItem(item.rawData, source.name)
          : resetMediaItem(item, source.name);
        const result = await inst.getMusicInfo(musicItem);
        if (result && !item.duration) {
          const dur = extractDurationMs(result);
          if (dur) item.duration = dur;
        }
        const coverUrl = await extractCoverUrl(result);
        if (coverUrl) return coverUrl;
      }
      const albumCover = await tryNeteaseAlbumCover();
      if (albumCover) return albumCover;
      return item.coverUrl || null;
    } catch {
      const albumCover = await tryNeteaseAlbumCover();
      if (albumCover) return albumCover;
      return item.coverUrl || null;
    }
  }

  // ==================== 获取歌曲详情页 URL ====================

  async getMusicDetailPageUrl(source: PluginSource, item: PluginSearchResult): Promise<string | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.getMusicDetailPageUrl !== 'function') return null;
      const musicItem = item.rawData
        ? resetMediaItem(item.rawData, source.name)
        : resetMediaItem(item, source.name);
      const result = await inst.getMusicDetailPageUrl(musicItem);
      const resultRecord = asRawRecord(result);
      return typeof result === 'string' ? result : (typeof resultRecord?.url === 'string' ? resultRecord.url : null);
    } catch {
      return null;
    }
  }
}