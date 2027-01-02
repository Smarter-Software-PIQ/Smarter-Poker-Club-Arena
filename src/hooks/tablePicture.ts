/**
 * A LAYOUT PASS THAT CANNOT CHANGE ANYTHING DOES NOT RUN (2026-12-22).
 *
 * useProtectedCardLayout measures and rewrites the whole table on every pass:
 * a few milliseconds on a desktop, 150 ms and more on a budget Android phone.
 * It asks for one whenever a watched element changes class or size or ANY
 * animation or transition on the table ends. Measured over ten ordinary turns
 * on the built app: 123 passes, none of which changed a style. Most were asked
 * for by effects that move nothing (the trail behind a dealt card, a glow, a
 * colour), and on a slow phone they left no time to run the player's tap.
 *
 * The proof used here is a fixed point. `tablePicture` writes down what a pass
 * can read: where every element of the table stands, its class, inline style
 * and data, its picture, and the window. When a pass starts from a picture and
 * leaves the same picture, the next pass from that picture is known to change
 * nothing, and is skipped. Anything different runs at once, exactly as before.
 *
 * Never skipped, whatever the picture says: a pass asked for from outside the
 * table (a new hand revision, a resize, fonts, a loaded image) and one that a
 * portrait's metadata or an unfinished refit asked for. And a pass proves
 * nothing unless it ran to its end: while art, a slot or a card in the air
 * holds it back, the next request runs.
 */

/** Paint that moves by itself and that no layout pass reads. */
const DECORATION =
  '.arena-fx, .deal-animation, .deal-animation__card, .seat__timer-ring, .seat__timer-wipe, .seat__timer-ink, .seat__holo';

/** What a pass can read of the table. */
export function tablePicture(page: Element): string {
  const parts: string[] = [`${innerWidth}x${innerHeight}@${devicePixelRatio}`];
  // Every element of the table, twice a pass: no iterators, no number formatting.
  const note = (element: Element) => {
    const box = element.getBoundingClientRect();
    parts.push(
      `${Math.round(box.left * 100)},${Math.round(box.top * 100)},${Math.round(box.width * 100)},${Math.round(box.height * 100)}`
    );
    const attributes = element.attributes;
    for (let i = 0; i < attributes.length; i++) {
      const { name, value } = attributes[i];
      if (name === 'class' || name === 'style' || name.startsWith('data-')) parts.push(name, value);
    }
    if (element instanceof HTMLImageElement)
      parts.push(element.currentSrc || element.src, String(element.naturalWidth));
  };
  const tabs = page
    .closest('.multi-table-page')
    ?.querySelector('.multi-table-page__tab-bar-wrapper');
  if (tabs) note(tabs);
  note(page);
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_ELEMENT, (node) =>
    (node as Element).matches(DECORATION) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  );
  while (walk.nextNode()) note(walk.currentNode as Element);
  return parts.join('\n');
}

export interface FixedPoint {
  /** True when a pass from this picture is already known to change nothing. */
  known(picture: string): boolean;
  /** A pass ran from `before` (null: it did not run to its end) and left `after`. */
  learn(before: string | null, after: string): void;
}

export function createFixedPoint(): FixedPoint {
  let proven: string | null = null;
  return {
    known: (picture) => picture === proven,
    learn(before, after) {
      proven = before === after ? after : null;
    },
  };
}
