import { tauriInvoke } from './invoke';

export const updateApi = {
  checkUpdateByRust: (owner: string, repo: string) =>
    tauriInvoke('check_update_by_rust', { owner, repo }),
  downloadUpdateFile: (url: string, expectedSha256?: string) =>
    tauriInvoke('download_update_file', {
      url,
      expectedSha256: expectedSha256 || null,
    }),
  runInstaller: (path: string) =>
    tauriInvoke('run_installer', { path }),
  isStoreBuild: () => tauriInvoke('is_store_build'),
};
