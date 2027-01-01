import { phoneReferenceLayout } from './topChairRail';

const pct = (n: number) => (100 * n).toFixed(3) + '%';
function set(image: HTMLElement, name: string, value: string) {
  if (image.style.getPropertyValue(name) !== value) image.style.setProperty(name, value);
}
/** Cut only the cap portrait with the actual skin alpha, in image coordinates.
 * Cards, nameplate, action and bounty remain in the foreground. */
export function alignPortraitRail(scaler: HTMLElement) {
  const page = scaler.closest<HTMLElement>('.table-page');
  if (!page || !['6', '9'].includes(page.dataset.seats ?? '')) return;
  const viewport = page.getBoundingClientRect();
  const board = scaler.querySelector('.community-area')?.getBoundingClientRect();
  for (const image of scaler.querySelectorAll<HTMLElement>(
    '.seat-wrapper:not(.seat-wrapper--hero,.seat-wrapper--cap) .seat__avatar-img[data-portrait]'
  )) {
    const rect = image.getBoundingClientRect();
    const half = parseFloat(getComputedStyle(image).getPropertyValue('--portrait-half'));
    if (!rect.width || !rect.height || !(half > 0)) continue;
    const edge = Math.max(0, 0.5 - (half * rect.height) / rect.width);
    let left = edge,
      right = edge;
    if (board?.width && rect.bottom > board.top && rect.top < board.bottom) {
      if (rect.left + rect.width / 2 < board.left)
        right = Math.max(edge, (rect.right - board.left + 2) / rect.width);
      if (rect.left + rect.width / 2 > board.right)
        left = Math.max(edge, (board.right - rect.left + 2) / rect.width);
    }
    left = Math.max(left, (viewport.left - rect.left) / rect.width);
    right = Math.max(right, (rect.right - viewport.right) / rect.width);
    if (left !== edge || right !== edge) {
      set(image, '--board-left', pct(left));
      set(image, '--board-right', pct(right));
    } else if (image.style.getPropertyValue('--board-left')) {
      for (const name of ['--board-left', '--board-right']) image.style.removeProperty(name);
    }
  }
  const skin = scaler.querySelector<HTMLImageElement>('.table-art');
  if (!skin?.src) return;
  const rail = skin.getBoundingClientRect();
  if (!rail.width || !rail.height) return;
  for (const image of scaler.querySelectorAll<HTMLImageElement>(
    '.seat-wrapper--cap .seat__avatar-img[data-portrait]'
  )) {
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;

    // The embedded phone table starts below the tabs. Keep the crown inside
    // that window without moving the seat or the rail's alpha mask. Desktop
    // raises the head to the tab bar on purpose (useProtectedCardLayout).
    const room = phoneReferenceLayout(window.innerWidth, window.innerHeight)
      ? Math.max(0, viewport.top + 3 - rect.top)
      : 0;
    // Keep object-position in source percentages for the painted bounds
    // shared by the game and its placement checks.
    const overflow = (rect.width * image.naturalHeight) / image.naturalWidth - rect.height;
    set(image, '--crown-inset', pct(overflow > 0 ? room / overflow : 0));
    // Recess shoulders, never the player. Where a wider window stands the
    // chair on the felt instead of the rail, the skin covers the whole
    // portrait, so most of it must start above the table to be cut at all.
    if (rail.top - rect.top < rect.height * 0.35) {
      for (const name of ['--rail-mask', '--rail-size', '--rail-origin'])
        image.style.removeProperty(name);
      continue;
    }
    set(image, '--rail-mask', 'url(' + JSON.stringify(skin.src) + ')');
    set(image, '--rail-size', pct(rail.width / rect.width) + ' ' + pct(rail.height / rect.height));
    set(
      image,
      '--rail-origin',
      (rect.width === rail.width
        ? '0%'
        : pct((rail.left - rect.left) / (rect.width - rail.width))) +
        ' ' +
        (rect.height === rail.height
          ? '0%'
          : pct((rail.top - rect.top) / (rect.height - rail.height)))
    );
  }
}
