/**
 * EVERY DESKTOP RING HOLDS ITS STATIONS (2026-12-17).
 *
 * On a heads-up desktop table the villain's chair was drawn 806px to the
 * right of its seat, off the table, at 1280x800 and 1440x900 (796px).
 *
 * Why it broke: opponentAvatarLayout.ts has a per-character spacing search
 * written for phones. It moves a chair (via --sp-opponent-x/-y on `.seat`)
 * until the chair's painted parts clear every other part and stay inside the
 * page. The desktop table only opted out of that search for 7 to 10 seats
 * (`fixedDesktopRail` was gated `seats >= 7`). On a staged desktop the
 * heads-up top chair's crown starts above the table page (under the tab bar)
 * at its own station, so every position near its seat failed the in-bounds
 * test and the search walked sideways until it found one: 806px away.
 *
 * Why no check caught it: the desktop browser matrix only drew 7, 8 and 9
 * seat rings, and its rail measure only asked whether a cap plate was above
 * the felt, never whether it was still over its own seat.
 *
 * So:
 *   - the desktop rail applies to every upright desktop ring, whatever the
 *     seat count; no seat-count gate may come back;
 *   - on a desktop rail a chair's horizontal offset is always zero; the only
 *     step allowed is a straight drop that brings a short ring's top crown
 *     under the tab bar, computed from declared layout (never painted pixels
 *     or the action pill), so it cannot change during a hand;
 *   - the Cobalt browser matrix draws 2, 3, 4, 5 and 6 seat desktop rings
 *     and fails any chair whose plate leaves its own station sideways.
 *
 * Four and five seat rings (same day): their side chairs stand level with
 * the board, and the outboard caption rule was gated to 7 to 10 seats, so a
 * CALL caption centred on the chair spread over the first and last board
 * cards at 1280x800. Short rings now grow the caption outboard from the
 * chair's centre; the 4 and 5 seat browser cases check captions against
 * the board cards.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const layout = read('src/components/table/opponentAvatarLayout.ts');
const suite = read('tests/e2e/table-proportions.spec.ts');
const seatCss = read('src/components/table/SeatSlot.css');

const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from, `missing: ${start}`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from + start.length);
  expect(to, `missing end after: ${start}`).toBeGreaterThan(from);
  return source.slice(from, to);
};

describe('every desktop ring holds its stations', () => {
  it('the desktop rail is not gated by seat count', () => {
    const rail = between(layout, 'const fixedDesktopRail = () =>', ';');
    expect(rail).toMatch(/table-page--desktop-ui/);
    expect(rail).toMatch(/table-page--desktop-landscape/);
    expect(rail).not.toMatch(/seats|maxPlayers|\d\s*\)/);
  });

  it('the spacing search never runs on a desktop rail and never moves a chair sideways there', () => {
    const branch = between(layout, 'if (fixedPhoneRail() || fixedDesktopRail()) {', 'return changed;');
    expect(branch).toMatch(/setProperty\('--sp-opponent-x', '0px'\)/);
    expect(branch).toMatch(/desktopCrownDrop\(/);
    expect(branch).not.toMatch(/--sp-opponent-x',\s*`/);
    // Only the rail's own crown drop may ask for another pass. Reporting the
    // reset of a wager owner shift as a change made a nine-seat all-in scene
    // loop forever between this reset and the wager allocator (WebKit CI,
    // 2026-12-17).
    expect(branch).toMatch(/\(railDrops\.get\(seat\) \?\? 0\) !== drop\) changed = true/);
    expect(branch.match(/changed = true/g)).toHaveLength(1);
  });

  it('the crown drop reads declared layout only and has one owner per ring', () => {
    const drop = between(layout, 'const desktopCrownDrop = (', '\n  };');
    expect(drop).toMatch(/--sp-art-rise/);
    expect(drop).not.toMatch(/seat__action|naturalWidth|getImageData|resolved\.get/);
    expect(drop).toMatch(/seats >= 2 && seats <= 5/);
  });

  it('the desktop browser matrix draws the short rings and checks every station', () => {
    for (const seats of [2, 3, 4, 5, 6])
      expect(suite).toMatch(new RegExp(`\\[\\d+, \\d+, 0, false, \\{ seats: ${seats} \\}\\]`));
    expect(suite).toMatch(/A chair never leaves its own station sideways/);
  });

  it('short-ring side captions grow outboard from the chair centre', () => {
    const rule = between(
      seatCss,
      ".table-page--desktop-ui:not(.table-page--desktop-landscape):is(\n    [data-seats='2'],",
      '\n}\n'
    );
    for (const seats of [3, 4, 5]) expect(rule).toMatch(new RegExp(`\\[data-seats='${seats}'\\]`));
    expect(rule).toMatch(/\.seat--cards-left > \.seat__action \{\s*left: calc\(50% - var\(--sp-tag-w, 0px\) \/ 2\);/);
    expect(rule).toMatch(/\.seat--cards-right\s*> \.seat__action \{\s*left: calc\(50% \+ var\(--sp-tag-w, 0px\) \/ 2\);/);
  });
});
