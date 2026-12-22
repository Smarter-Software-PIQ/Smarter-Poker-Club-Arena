import { useUserStore } from '../stores/useUserStore';
import { readLocalSession } from './authUtils';

/**
 * True when `userId` matches the signed-in account in `useUserStore` (or the
 * local auth session before store hydration). Fails closed (`false`) for
 * guests, other players, or unhydrated unit-test environments.
 *
 * Kept in its own module so `src/lib/ownProfile.ts` remains store-free for
 * isolated browser/push fixtures (`tests/push-browser/harnessServer.mjs`).
 */
export function isOwnAuthenticatedUser(userId: string | null | undefined): boolean {
  if (!userId || userId === 'guest') return false;
  const storeUid =
    typeof useUserStore?.getState === 'function'
      ? (useUserStore.getState().user?.id ?? null)
      : null;
  if (storeUid) return storeUid === userId;
  const sessionUid =
    typeof readLocalSession === 'function' ? (readLocalSession()?.userId ?? null) : null;
  return Boolean(sessionUid && sessionUid === userId);
}
