import { useToast } from './toast';
import { errorMessageText } from '../utils/errorMessage';
import { useSettings } from '../features/settings/useSettings';
import type { PluginSource } from '../types/index';
import { pluginApi } from '../services/tauri/pluginApi';
import {
  addPluginSource,
  getStoredPlugins,
  loadPluginFromScript,
  persistPluginScriptToDataDir,
} from '../services/domain/pluginEngine';

function compareVer(a: string, b: string): number {
  const pa = (a || '0').split(/[.-]/).filter(Boolean);
  const pb = (b || '0').split(/[.-]/).filter(Boolean);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = parseInt(pa[i]) || 0;
    const nb = parseInt(pb[i]) || 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}

async function installPluginFromPath(
  filePath: string,
): Promise<'installed' | 'skipped'> {
  const { showToast } = useToast();
  const script = await pluginApi.readPluginFile(filePath);
  if (!script || script.trim().length === 0) {
    throw new Error('插件文件为空');
  }

  const source: PluginSource | null = await loadPluginFromScript(script, filePath);
  if (!source) {
    throw new Error('插件加载失败');
  }

  const savedPath = await persistPluginScriptToDataDir(source, script);
  if (savedPath) {
    source.filePath = savedPath;
  }

  const { settings } = useSettings();
  if (!settings.value.plugins.skipVersionCheck) {
    const existing = getStoredPlugins().find(p => p.name === source.name);
    if (existing) {
      const cmp = compareVer(source.version, existing.version);
      if (cmp <= 0) {
        showToast(
          `已存在同名插件 v${existing.version}，新版本 v${source.version} 未高于已安装版本，已跳过`,
          'info',
        );
        return 'skipped';
      }
    }
  }

  addPluginSource(source);
  return 'installed';
}

export async function importPluginScriptsFromPaths(paths: string[]): Promise<void> {
  const { showToast, showProgressToast } = useToast();
  let cancelled = false;
  const progress = showProgressToast(`正在导入插件文件 (0/${paths.length})`, {
    cancellable: true,
    onCancel: () => { cancelled = true; },
  });
  const names: string[] = [];
  let failCount = 0;
  let processed = 0;

  for (let i = 0; i < paths.length; i++) {
    if (cancelled) break;
    const fileName = paths[i].split(/[\\/]/).pop() || paths[i];
    progress.update(
      `正在导入 ${fileName} (${i + 1}/${paths.length})`,
      ((i + 1) / paths.length) * 100,
    );
    try {
      const result = await installPluginFromPath(paths[i]);
      if (result === 'installed') {
        names.push(fileName);
        showToast(`成功安装插件: ${fileName}`, 'success');
      }
    } catch (e: unknown) {
      failCount++;
      showToast(`${fileName}: ${errorMessageText(e) || '安装失败'}`, 'error');
    }
    processed++;
  }

  if (cancelled) {
    progress.complete(`已取消导入（已处理 ${processed}/${paths.length}）`, 'info');
    return;
  }
  if (names.length > 0) {
    progress.complete(
      `成功导入 ${names.length} 个插件: ${names.join(', ')}${failCount > 0 ? `，${failCount} 个失败` : ''}`,
      'success',
    );
  } else if (failCount > 0) {
    progress.fail(`所有插件导入失败 (${failCount} 个)`);
  } else {
    progress.complete('已处理所有插件文件', 'info');
  }
}
