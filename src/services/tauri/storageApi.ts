import { tauriInvoke } from './invoke';
import type {
  StorageCategoryClearResult,
  StorageClearAllResult,
  StorageReportData,
  StorageVacuumResult,
} from './contractsCommands';

/** 存储空间分类管理 IPC 封装（命令与类型登记在 contractsCommands.ts）。 */
export const storageApi = {
  getReport: (): Promise<StorageReportData> => tauriInvoke('storage_report'),
  clearCategory: (categoryId: string): Promise<StorageCategoryClearResult> =>
    tauriInvoke('clear_storage_category', { categoryId }),
  clearAll: (): Promise<StorageClearAllResult> => tauriInvoke('clear_all_storage_caches'),
  vacuumDatabase: (): Promise<StorageVacuumResult> => tauriInvoke('vacuum_library_db'),
};
