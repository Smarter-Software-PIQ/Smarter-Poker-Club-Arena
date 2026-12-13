/**
 * THE SELF-HOSTED FONT FILE GETS A NAME EVERY FILE SYSTEM ACCEPTS (2026-09-26),
 * AND DYNAMIC KIT URLS ARE CONTENT-ADDRESSED (2026-12-12).
 *
 * `self-host-fonts.mjs` downloads each woff2 the Google stylesheet names into
 * dist/fonts/. A normal URL (https://fonts.gstatic.com/s/inter/v19/xyz.woff2)
 * becomes inter-v19-xyz.woff2, the name the append-only font pool on the
 * origin already holds, so it is kept exactly. But Google sometimes answers
 * with a kit URL instead (https://fonts.gstatic.com/l/font?kit=...&skey=...),
 * and the old rule turned that into a file name full of ':' and '?'. The
 * publish run of 2026-09-26 06:11 UTC (run 36222857383) failed on exactly that:
 * the dist upload refuses such a path.
 *
 * On 2026-12-12 (publish run 48911533128), Google's dynamic `/l/font?kit=...`
 * endpoint returned different woff2 bytes for an already-seen kit URL (1030 KB
 * vs 1096 KB minutes later in runs 48911540456/48911592079). Hashing only the
 * URL produced the same filename `gstatic-52c3a5304906da8d2af0.woff2` for
 * different bytes, so `.github/scripts/publish-origin-activate.sh` rightly
 * refused to overwrite an immutable URL in `/srv/club-arena/pool/fonts/`.
 * When `bytes` is supplied, non-`/s/` URLs hash both the URL and the bytes so
 * identical responses reuse the pooled file while distinct bytes land at a new
 * additive path without colliding with older cached shells.
 */
import { createHash } from 'node:crypto';

const STATIC_PREFIX = 'https://fonts.gstatic.com/s/';

export function fontFileName(url, bytes) {
  if (url.startsWith(STATIC_PREFIX) && !url.includes('?')) {
    const name = url.slice(STATIC_PREFIX.length).split('/').join('-');
    if (
      name !== '.' &&
      name !== '..' &&
      !name.startsWith('.') &&
      name !== 'fonts.css' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*\.woff2$/.test(name)
    ) {
      return name;
    }
  }
  const hasher = createHash('sha256').update(url);
  if (bytes !== undefined) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError('fontFileName bytes must be a Uint8Array or Buffer');
    }
    hasher.update('\0').update(bytes);
  }
  const hash = hasher.digest('hex').slice(0, 20);
  return `gstatic-${hash}.woff2`;
}
