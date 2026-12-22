import { usePlayerCore } from '../../composables/playerCore';

export function usePlayer() {
  return usePlayerCore().legacyApi;
}
