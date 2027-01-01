import { masterBus } from '../core/MasterBus';
import { isNativePlatform, IS_NATIVE_BUILD } from './appBase';
import { leaveForHub } from './openExternal';

/**
 * Opens a World Hub page without closing what the player has running: in the "+"
 * tab on screen, over the app on a phone, or in a tab beside live tables. Returns
 * false when nothing is running, and a plain page change is right.
 */
export function openHubPage(
  path: string,
  inTab: { openHub: (path: string) => boolean } | null
): boolean {
  if (inTab?.openHub(path)) return true;
  if (IS_NATIVE_BUILD && isNativePlatform()) {
    leaveForHub(path);
    return true;
  }
  if (Number(document.body?.dataset.caLiveTables ?? '0') > 0) {
    masterBus.emit('OPEN_HUB_TAB', { path });
    return true;
  }
  return false;
}
