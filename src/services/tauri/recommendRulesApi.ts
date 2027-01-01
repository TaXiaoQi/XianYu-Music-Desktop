import { tauriInvoke } from './invoke';

export interface GuessMatchCandidatePayload {
  title: string;
  artist: string;
  duration_ms: number;
}

/** 日推 / 猜你喜欢纯规则 IPC 封装（薄壳转发 Core Rust recommend_match 单一实现）。 */
export const recommendRulesApi = {
  extractReleaseTsBatch: async (rawItems: readonly unknown[]): Promise<number[]> => {
    if (rawItems.length === 0) return [];
    let raw: string;
    try {
      raw = await tauriInvoke('recommend_extract_release_ts_batch', {
        itemsJson: JSON.stringify(rawItems),
      });
    } catch {
      return rawItems.map(() => 0);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return rawItems.map(() => 0);
      return rawItems.map((_, i) => {
        const v: unknown = parsed[i];
        return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
      });
    } catch {
      return rawItems.map(() => 0);
    }
  },

  pickGuessMatchIndex: (
    targetTitle: string,
    targetSinger: string,
    candidates: readonly GuessMatchCandidatePayload[],
  ): Promise<number> =>
    tauriInvoke('recommend_pick_guess_match_index', {
      targetTitle,
      targetSinger,
      candidatesJson: JSON.stringify(candidates),
    }).catch(() => -1),
};
