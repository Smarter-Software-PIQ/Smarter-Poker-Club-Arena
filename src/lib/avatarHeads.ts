import { AVATAR_CROWN_TOP } from '../components/table/avatarCrownBounds';
import { mediaUrl } from '../utils/mediaBase';
import { AVATAR_ART_REVISION } from './avatarArtRevision';

/** The catalog name of a library avatar (`vip_wolf`), however its address is
 * written: the Hub original, the table art or the storage copy. */
export function libraryAvatarKey(url: string): string | null {
  const match =
    /\/avatars\/(?:table\/)?(free|vip)[_/]([\w-]+?)(?:@2x)?\.(?:webp|png)(?:[?#]|$)/i.exec(url);
  if (!match) return null;
  const key = `${match[1].toLowerCase()}_${match[2]}`;
  return Object.prototype.hasOwnProperty.call(AVATAR_CROWN_TOP, `${key}@2x.webp`) ? key : null;
}

/** The square head tile of a library avatar, cut to the window the table uses.
 * Built by scripts/build-avatar-heads.py from the 1024px originals. */
export function avatarHeadTile(url: string): string | null {
  const key = libraryAvatarKey(url);
  return key && mediaUrl(`images/avatar-heads/${AVATAR_ART_REVISION}/${key}.webp`);
}
