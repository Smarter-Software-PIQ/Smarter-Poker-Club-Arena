import { foregroundContours, transparentPortraits } from './portraitCatalog';
import { isAllowedCustomAvatarUrl } from './storageUrl';

const pending = '#sp-check-alpha';

/** Match the artwork, independent of its delivery size and signed query.
 * The identifier is a catalog index, never an entitlement. */
export function customPortraitSource(url: string): string {
  const source = url.split('#', 1)[0];
  const asset = source.split('?', 1)[0].replace('/render/image/public/', '/object/public/');
  if (!isAllowedCustomAvatarUrl(asset)) return source + pending;
  const path = asset.split('/custom-avatars/')[1];
  let id = 0;
  for (const c of path) id = (Math.imul(31, id) + c.charCodeAt(0)) >>> 0;
  if (foregroundContours.has(id)) return source + '#sp-contour-' + id;
  return transparentPortraits.has(id) ? source : source + pending;
}

/** A transparent export must have open space at the crown and on both
 * shoulders. A stray transparent pixel or a frame around a photo is not a cutout. */
export function hasOpenSilhouette(pixels: Uint8ClampedArray, side: number): boolean {
  if (side < 16 || pixels.length !== side * side * 4) return false;
  let clear = 0,
    solid = 0,
    left = 0,
    right = 0;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const alpha = pixels[(y * side + x) * 4 + 3];
      if (alpha >= 192) solid++;
      if (alpha > 16) continue;
      clear++;
      if (y >= side / 2) continue;
      if (x < side / 4) left++;
      if (x >= (side * 3) / 4) right++;
    }
  }
  const area = side * side;
  return clear >= area * 0.16 && solid >= area * 0.05 && Math.min(left, right) >= area * 0.035;
}

/** New storage objects are invisible until decoded. Snapshot a single checked
 * frame, so an animated later frame cannot reveal an opaque backdrop. */
async function verifiedFrame(source: string): Promise<string | null> {
  const probe = new Image();
  probe.crossOrigin = 'anonymous';
  probe.src = source;
  await probe.decode();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  const ratio = Math.min(1, 640 / Math.max(probe.naturalWidth, probe.naturalHeight));
  canvas.width = Math.round(probe.naturalWidth * ratio);
  canvas.height = Math.round(probe.naturalHeight * ratio);
  context.drawImage(probe, 0, 0, canvas.width, canvas.height);
  const sample = document.createElement('canvas');
  sample.width = sample.height = 64;
  const check = sample.getContext('2d');
  if (!check) return null;
  check.drawImage(canvas, 0, 0, 64, 64);
  return hasOpenSilhouette(check.getImageData(0, 0, 64, 64).data, 64)
    ? canvas.toDataURL('image/webp', 0.98)
    : null;
}

/** The same gate covers gallery, seat, replay and roster image loads.
 * Bind the verdict to this exact URL, including across React seat reuse. */
export function installPortraitGate(fallback: string) {
  const loaded = async (event: Event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.src.endsWith(pending)) return;
    const source = image.src;
    const frame = await verifiedFrame(source).catch(() => null);
    if (image.src !== source || !image.isConnected) return;
    image.removeAttribute('srcset');
    image.src = frame ?? fallback;
  };
  document.addEventListener('load', loaded, true);
  return () => document.removeEventListener('load', loaded, true);
}

/** Auth/profile photos can be valid in a social card. On the felt only
 * table art and the vetted storage paths can bypass alpha qualification. */
export function seatPortraitSource(source: string): string {
  if (/^https:\/\/smarter\.poker\/avatars\/table\/[\w@.-]+\.(?:png|webp)(?:[?#]|$)/i.test(source))
    return source;
  if (source.includes('/custom-avatars/')) return customPortraitSource(source);
  return source.split('#', 1)[0] + pending;
}
