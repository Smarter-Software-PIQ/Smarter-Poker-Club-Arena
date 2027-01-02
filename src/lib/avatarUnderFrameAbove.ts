/**
 * Dan 2027-01-02: a tall avatar is always recessed under the name frame above
 * it, never over it.
 *
 * Seats paint in rows (`seatLayer` in tableGeometry.ts), so a resting chair is
 * already under every chair above it. A seat lifted for its cards (a tabled
 * hand, the player's own seat) carries its avatar up with it, because the seat
 * is one sealed stacking context. Those avatars get the frame's rectangle cut
 * out of them: the cards stay on top, the portrait still passes underneath.
 *
 * Paint only. Nothing here reads or writes a size or a position.
 */
type Box = { left: number; top: number; right: number; bottom: number };

/** An even-odd clip that leaves `box` whole except for the frames, in the
 * avatar's own pixels (`scale` is painted px per own px). */
export function frameCutout(box: Box, frames: readonly Box[], scale: number): string {
  const px = (value: number) => Math.round((value / scale) * 10) / 10;
  const rect = (l: number, t: number, r: number, b: number) =>
    `M${px(l)} ${px(t)}H${px(r)}V${px(b)}H${px(l)}Z`;
  const reach = 2000 * scale;
  // The frame's ring and glow sit just outside its box.
  const edge = 2 * scale;
  return `path(evenodd, "${[
    rect(-reach, -reach, reach, reach),
    ...frames.map((f) =>
      rect(
        f.left - box.left - edge,
        f.top - box.top - edge,
        f.right - box.left + edge,
        f.bottom - box.top + edge
      )
    ),
  ].join('')}")`;
}

const meets = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

const LIFTED = '.seat-wrapper--showing, .seat-wrapper--hero';

/** Recess every lifted avatar under the frames above it. Idempotent, and it
 * measures nothing while no seat is lifted. */
export function recessLiftedAvatars(scaler: HTMLElement): void {
  if (!scaler.querySelector(LIFTED) && !scaler.querySelector('[data-under-frame]')) return;
  const seats = [...scaler.querySelectorAll<HTMLElement>('.seat-wrapper')].map((wrapper) => ({
    wrapper,
    avatar: wrapper.querySelector<HTMLElement>('.seat__avatar'),
    art: wrapper.querySelector<HTMLElement>('.seat__avatar-img')?.getBoundingClientRect(),
    frame: wrapper.querySelector<HTMLElement>('.seat__info')?.getBoundingClientRect(),
  }));
  const layer = (wrapper: HTMLElement) => Number(getComputedStyle(wrapper).zIndex) || 0;
  const cuts = seats.map(({ wrapper, avatar, art, frame }) => {
    if (!avatar || !art?.height || !frame?.height || !wrapper.matches(LIFTED))
      return { avatar, clip: '' };
    const over = seats.filter(
      (above) =>
        above.wrapper !== wrapper &&
        above.frame?.height &&
        above.frame.top < frame.top &&
        meets(art, above.frame) &&
        layer(above.wrapper) <= layer(wrapper)
    );
    if (!over.length) return { avatar, clip: '' };
    const box = avatar.getBoundingClientRect();
    const scale = box.width / (avatar.offsetWidth || box.width) || 1;
    return {
      avatar,
      clip: frameCutout(
        box,
        over.map((above) => above.frame!),
        scale
      ),
    };
  });
  // Writes after every read, and only when something changed.
  for (const { avatar, clip } of cuts) {
    if (!avatar || (avatar.dataset.underFrame ?? '') === clip) continue;
    if (clip) {
      avatar.style.setProperty('clip-path', clip);
      avatar.dataset.underFrame = clip;
    } else {
      avatar.style.removeProperty('clip-path');
      delete avatar.dataset.underFrame;
    }
  }
}
