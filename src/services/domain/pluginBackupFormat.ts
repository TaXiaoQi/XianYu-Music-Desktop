import {
  STRINGIFIED_TRACK_ID_BACKUP_VERSION,
  type SupportedPluginBackupFormat,
} from './pluginBackupTypes';
import { asRawRecord, type PluginRawItem } from './pluginRawData';


interface DetectedBackupSheet {
  name?: string;
  title?: string;
  musicList?: PluginRawItem[];
}

interface DetectedBackup {
  format: SupportedPluginBackupFormat;
  sheets: DetectedBackupSheet[];
  version: number | null;
  restoreStringifiedIds: boolean;
}

function inferFormatFromSongFields(sheets: DetectedBackupSheet[]): SupportedPluginBackupFormat | null {
  let bakaScore = 0;
  let mfScore = 0;
  let sampleCount = 0;
  const MAX_SAMPLES = 50;

  for (const sheet of sheets) {
    const musicList: PluginRawItem[] = Array.isArray(sheet?.musicList) ? sheet.musicList : [];
    for (const song of musicList) {
      if (sampleCount >= MAX_SAMPLES) break;
      sampleCount++;

      if (typeof song.artist === 'string' && song.artist.trim()) bakaScore += 2;
      if (typeof song.title === 'string' && song.title.trim() && !song.name) bakaScore += 1;
      if (typeof song.album === 'string' && song.album.trim() && !song.albumName) bakaScore += 1;

      if (typeof song.singer === 'string' && song.singer.trim()) mfScore += 2;
      if (typeof song.name === 'string' && song.name.trim() && !song.title) mfScore += 1;
      if (typeof song.albumName === 'string' && song.albumName.trim()) mfScore += 1;
      if (song.musicId !== undefined && song.id === undefined) mfScore += 2;
    }
    if (sampleCount >= MAX_SAMPLES) break;
  }

  if (sampleCount === 0) return null;
  const threshold = Math.max(sampleCount * 0.3, 2);
  if (bakaScore > mfScore + threshold) return 'bakamusic';
  if (mfScore > bakaScore + threshold) return 'musicfree';
  return null;
}

function getBackupIdentityFields(data: unknown): string[] {
  const root = asRawRecord(data);
  const nested = asRawRecord(root?.data);
  return [
    root?.author,
    root?.creator,
    root?.exportedBy,
    root?.appName,
    root?.app,
    nested?.author,
    nested?.creator,
    root?.schema,
  ]
    .filter((field): field is string => typeof field === 'string')
    .map(field => field.normalize('NFKC').trim().toLowerCase());
}

function hasToskysunSignature(data: unknown): boolean {
  return getBackupIdentityFields(data).some(field => field.includes('toskysun'));
}

function hasMusicFreeAuthorSignature(data: unknown): boolean {
  return getBackupIdentityFields(data).some(field => field.includes('时迁酱'));
}

function flattenLxMeta(rawSong: PluginRawItem): PluginRawItem {
  const meta = asRawRecord(rawSong?.meta) as PluginRawItem | null;
  if (!meta) return rawSong;
  const { meta: _meta, ...rest } = rawSong;
  return {
    ...meta,
    qualities: asRawRecord(meta._qualitys) ?? rest.qualities,
    img: meta.picUrl ?? rest.img,
    localPath: meta.filePath ?? rest.localPath,
    ...rest,
  };
}

export function detectBackup(data: unknown): DetectedBackup {
  const root = asRawRecord(data);
  const rootData = asRawRecord(root?.data);
  const version = typeof root?.version === 'number' ? root.version : null;

  const lxData = root?.type === 'myList' && root?.data ? rootData
    : root?.type === 'allData_v3' && rootData?.lists ? rootData.lists
    : root;

  const lxBackupType = typeof root?.type === 'string' ? root.type : undefined;
  const lxBackupLists: unknown[] | null =
    (lxBackupType === 'allData_v2' || lxBackupType === 'allData') && Array.isArray(root?.playList)
      ? root.playList as unknown[]
      : (lxBackupType === 'playList_v3' || lxBackupType === 'playList_v2' || lxBackupType === 'playList') && Array.isArray(root?.data)
        ? root.data as unknown[]
        : null;
  if (lxBackupLists) {
    const sheets: DetectedBackupSheet[] = [];
    for (const list of lxBackupLists) {
      const listRecord = asRawRecord(list);
      if (!listRecord || !Array.isArray(listRecord.list) || listRecord.list.length === 0) continue;
      sheets.push({
        name: String(listRecord.name || '未命名歌单'),
        musicList: (listRecord.list as PluginRawItem[]).map(flattenLxMeta),
      });
    }
    return { format: 'lxmusic', sheets, version: null, restoreStringifiedIds: false };
  }

  if (lxBackupType === 'setting_v2' || lxBackupType === 'setting') {
    throw new Error('未找到可导入的歌单');
  }

  const lxDataRecord = asRawRecord(lxData);
  if (lxDataRecord && (Array.isArray(lxDataRecord.defaultList) || Array.isArray(lxDataRecord.loveList) || Array.isArray(lxDataRecord.userList))) {
    const sheets: DetectedBackupSheet[] = [];
    if (Array.isArray(lxDataRecord.loveList) && lxDataRecord.loveList.length > 0) {
      sheets.push({ name: '我的收藏', musicList: (lxDataRecord.loveList as PluginRawItem[]).map(flattenLxMeta) });
    }
    if (Array.isArray(lxDataRecord.userList)) {
      for (const list of lxDataRecord.userList) {
        const listRecord = asRawRecord(list);
        if (listRecord && Array.isArray(listRecord.list) && listRecord.list.length > 0) {
          sheets.push({
            name: String(listRecord.name || '未命名歌单'),
            musicList: (listRecord.list as PluginRawItem[]).map(flattenLxMeta),
          });
        }
      }
    }
    if (Array.isArray(lxDataRecord.defaultList) && lxDataRecord.defaultList.length > 0) {
      sheets.push({ name: '试听列表', musicList: (lxDataRecord.defaultList as PluginRawItem[]).map(flattenLxMeta) });
    }
    return { format: 'lxmusic', sheets, version: null, restoreStringifiedIds: false };
  }

  const schema = typeof root?.schema === 'string' ? root.schema : '';
  if (schema.startsWith('bakamusic')) {
    const sheets: DetectedBackupSheet[] = Array.isArray(rootData?.musicSheets)
      ? rootData.musicSheets as DetectedBackupSheet[]
      : Array.isArray(root?.musicSheets)
        ? root.musicSheets as DetectedBackupSheet[]
        : [];
    return {
      format: 'bakamusic',
      sheets,
      version,
      restoreStringifiedIds: version === STRINGIFIED_TRACK_ID_BACKUP_VERSION,
    };
  }

  const nestedSheets: DetectedBackupSheet[] | null = Array.isArray(rootData?.musicSheets)
    ? rootData.musicSheets as DetectedBackupSheet[]
    : null;
  const topLevelSheets: DetectedBackupSheet[] | null = Array.isArray(root?.musicSheets)
    ? root.musicSheets as DetectedBackupSheet[]
    : null;
  const identifiedSheets = nestedSheets ?? topLevelSheets ?? [];

  if (hasToskysunSignature(data)) {
    return {
      format: 'bakamusic',
      sheets: identifiedSheets,
      version,
      restoreStringifiedIds: version === STRINGIFIED_TRACK_ID_BACKUP_VERSION,
    };
  }

  if (hasMusicFreeAuthorSignature(data)) {
    return {
      format: 'musicfree',
      sheets: identifiedSheets,
      version,
      restoreStringifiedIds: false,
    };
  }


  if (nestedSheets) {
    const inferred = inferFormatFromSongFields(nestedSheets);
    if (inferred === 'musicfree') {
      return { format: 'musicfree', sheets: nestedSheets, version, restoreStringifiedIds: false };
    }
    return {
      format: 'bakamusic',
      sheets: nestedSheets,
      version,
      restoreStringifiedIds: version === STRINGIFIED_TRACK_ID_BACKUP_VERSION,
    };
  }

  if (topLevelSheets) {
    const inferred = inferFormatFromSongFields(topLevelSheets);
    if (inferred === 'bakamusic') {
      return {
        format: 'bakamusic',
        sheets: topLevelSheets,
        version,
        restoreStringifiedIds: version === STRINGIFIED_TRACK_ID_BACKUP_VERSION,
      };
    }
    return { format: 'musicfree', sheets: topLevelSheets, version, restoreStringifiedIds: false };
  }

  throw new Error('无法识别备份格式，请选择 BakaMusic、MusicFree 或洛雪音乐导出的备份文件');
}