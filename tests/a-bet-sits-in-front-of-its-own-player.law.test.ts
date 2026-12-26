/**
 * LAW: a bet sits in front of the player who made it, on every screen.
 *
 * Dan, 2026-10-25, with two phone screenshots of a nine-handed tournament:
 * "FOR MOBILE, CHIPS ARE STILL DISPLAYING IN THE WRONG LOCATIONS INSTEAD OF
 * ALWAYS 100% OF THE TIME BEING IN FRONT OF THE USER WHO BET THE CHIPS. IT
 * WORKS PERFECT ON DESK TOP AND ON IPAD ... MAKE THE MOBILE LAYOUT AND CHIP
 * POSITIONS THE SAME AS DESKTOP AND IPAD."
 *
 * What went wrong: on portrait viewports up to 768px the placement pass in
 * useProtectedCardLayout MOVED every wager to the best clear spot it could
 * find anywhere on the felt, through ever-wider fallback tiers, so a raise
 * printed beside the player two chairs away, in an empty chair's lane, or in
 * a neighbour's front. The pins below keep it in front of its own player:
 *
 *   1. the placement pass searches from the wager's own rest point, counts
 *      empty chairs, keeps the ownership rule in every tier, and leaves a
 *      wager with no clear spot of its own at its rest point;
 *   2. a top pod that drops below the jackpot takes its bet with it;
 *   3. at the desktop layout a phone now renders, every bet rests on the felt
 *      and nearer its own chair than any other chair, clear of its own tag.
 *
 * 2026-12-25, ChrisMorgan21, Nightly 35K: ZoeA's 6.8 BB all-in was drawn at
 * bluffsh4rk's name plate and he folded to a bet nobody had made. Every pin
 * above was green. They read the solver's words, and its sum was wrong: "whose
 * is it" was measured from the middle of the PORTRAIT, and the plate hanging
 * under it belongs to the player too. So:
 *
 *   4. the rule is tested on that table's own numbers, not on its spelling;
 *   5. it exists once (src/lib/seatOwnership.ts) and nothing measures it again;
 *   6. a wager with no clear spot costs lettering or margin, never a player,
 *      and the painted result is checked in the real app at four phone sizes
 *      (tests/live-turn/phone-table-layout.pw.ts) and on the live site.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seatLayoutFor } from '../src/lib/tableSeatGeometry';
import { boxCentre, chairBody, seatBody, standsWithOwner } from '../src/lib/seatOwnership';
import {
  greedyProtectedWagers,
  packProtectedWagers,
  wagerBoxesOverlap,
} from '../src/lib/protectedWagerPlacement';
import {
  chipRadiusWidthPct,
  chipRestPosition,
  fitSeatToViewport,
  isInsideFelt,
  seatPodPx,
  type Pos,
} from '../src/components/table/tableGeometry';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

describe('a bet sits in front of its own player', () => {
  it("the portrait placement pass keeps every wager its own player's", () => {
    const hook = read('src/hooks/useProtectedCardLayout.ts');
    // Searched from the wager's own rest point in front of its player...
    expect(hook).toMatch(/const anchor = \{/);
    // A compatible settled slot stays fixed; new slots use the wager's rest point.
    expect(hook).toMatch(
      /const retainedAnchor = trial && stored && stillOwned \? markerCentre : null/
    );
    expect(hook).toMatch(/const costAnchor = retainedAnchor \?\? anchor/);
    expect(hook).toMatch(/slot\.top \+ slot\.height \/ 2 - costAnchor\.y/);
    // ...no tier drops the ownership rule...
    // (Since 2026-12-25 ownership is asked first, once: every pool is drawn from
    // ownSlots, and a slot added afterwards must pass the same question.)
    expect(hook).toMatch(
      /const ownSlots = placed\.filter\(\(slot\) => ownedBy\(slot\) && offered\(slot\)\)/
    );
    expect(hook).toMatch(/const clearOfTable = ownSlots\.filter\(/);
    expect(hook).toMatch(/const owned = nearestFirst\(clearOfTable\);/);
    expect(hook).toMatch(/const wide = distinct\(owned, 160\);/);
    expect(hook).toMatch(/any: wide,/);
    expect(hook).toMatch(/const overPrinting = nearestFirst\(\s*ownSlots\.filter\(/);
    expect(hook).toMatch(/least: \(\) =>\s*distinct\(\s*ownSlots\s/);
    const pushed = [...hook.matchAll(/clearOfTable\.push\(/g)].length;
    const asked =
      [...hook.matchAll(/if \(ownedBy\(candidate\)\) clearOfTable\.push\(candidate\)/g)].length +
      [
        ...hook.matchAll(
          /!ownedBy\(next\)\s*\)\s*continue;\s*if \([^\n]*\)\s*clearOfTable\.push\(next\)/g
        ),
      ].length;
    expect(pushed).toBeGreaterThan(0);
    expect(asked).toBe(pushed);
    // ...and a wager with no clear spot of its own stays at its rest point.
    expect(hook).toMatch(/if \(!next\) \{[\s\S]{0,400}removeProperty\(name\)/);
  });

  it('a dropped top pod carries its bet with it', () => {
    const css = read('src/components/table/SeatSlot.css');
    expect(css).not.toMatch(/\.seat-wrapper--top\s+\.seat__bet-chips\s*\{[^}]*--sp-top-seat-shift/);
  });

  it('at the desktop layout a phone renders, every bet is on the felt and nearest its own chair', () => {
    const isHero = (p: Pos) => p.y >= 100 && p.x === 50;
    for (const count of [2, 3, 4, 5, 6, 7, 8, 9])
      for (const taper of [0, undefined]) {
        const width = 600;
        const size = { w: 600 * 0.86, h: 1060, portraitTags: true, portraitTaper: taper };
        const seats = seatLayoutFor(count).map((raw) => {
          const pod = seatPodPx(width, isHero(raw), size.w, {
            seats: count,
            canvasHeightPx: size.h,
          });
          return { seat: fitSeatToViewport(raw, size, width, pod, undefined, count), pod };
        });
        const px = (p: Pos) => ({ x: (p.x * size.w) / 100, y: (p.y * size.h) / 100 });
        for (const { seat, pod } of seats) {
          const rest = px(chipRestPosition(seat, size, pod));
          expect(
            isInsideFelt(chipRestPosition(seat, size, pod), size, chipRadiusWidthPct(size))
          ).toBe(true);
          const own = Math.hypot(rest.x - px(seat).x, rest.y - px(seat).y);
          for (const other of seats) {
            if (other.seat === seat) continue;
            const o = px(other.seat);
            expect(own, `${count}-max ${seat.x},${seat.y}`).toBeLessThan(
              Math.hypot(rest.x - o.x, rest.y - o.y)
            );
          }
        }
      }
  });
});

const at = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});

describe('whose bet it is (2026-12-25, ZoeA and bluffsh4rk)', () => {
  // Measured on the rebuilt table: 600px phone layout, nine chairs, the
  // tournament panel open.
  const bluffsh4rk = { art: at(425.3, 247.8, 110.1, 110.1), plate: at(431, 354.7, 98.7, 50.2) };
  const zoeA = { art: at(425.3, 397.7, 110.1, 110.1), plate: at(431, 504.6, 98.7, 50.2) };
  const centre = ({ art, plate }: typeof zoeA) => boxCentre(seatBody(art, plate)!);
  const hers = (bet: ReturnType<typeof at>) =>
    standsWithOwner(boxCentre(bet), centre(zoeA), [{ ...centre(bluffsh4rk), gap: 0 }]);
  const drawnThen = at(364.8, 378.4, 63.2, 33.2);
  const drawnNow = at(368.7, 494.9, 63.2, 33.2);

  it('refuses the spot her chips were drawn at, and accepts the one they have now', () => {
    expect(hers(drawnThen)).toBe(false);
    expect(hers(drawnNow)).toBe(true);
  });

  it('would have accepted it from the portraits alone: the plate is what matters', () => {
    expect(
      standsWithOwner(boxCentre(drawnThen), boxCentre(zoeA.art), [
        { ...boxCentre(bluffsh4rk.art), gap: 0 },
      ])
    ).toBe(true);
  });

  it('knows a player with no picture, and an empty chair, as somebody', () => {
    const chair = (inner: string) => {
      document.body.innerHTML = `<div class="seat-wrapper">${inner}</div>`;
      for (const element of document.querySelectorAll<HTMLElement>('[data-box]')) {
        const [left, top, width, height] = element.dataset.box!.split(',').map(Number);
        element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
      }
      return chairBody(document.querySelector('.seat-wrapper')!);
    };
    const plate = '<div class="seat__info" data-box="10,100,80,40"></div>';
    const body = { left: 10, top: 20, width: 80, height: 120 };
    for (const art of ['seat__avatar-img', 'hud-box', 'seat__avatar'])
      expect(
        chair(`<div class="seat"><i class="${art}" data-box="10,20,80,80"></i>${plate}</div>`)
      ).toEqual(body);
    expect(chair('<div class="seat seat--empty" data-box="5,5,50,50"></div>')).toMatchObject({
      width: 50,
      height: 50,
    });
  });

  it('is asked in one place only', () => {
    for (const file of [
      'src/hooks/useProtectedCardLayout.ts',
      'src/components/table/wagerClearance.ts',
      'src/components/table/mobileAvatarEnlargement.ts',
    ]) {
      const source = read(file);
      expect(source, file).toContain('lib/seatOwnership');
      // The old sums: distances taken from a portrait's own middle.
      expect(source, file).not.toMatch(/PlayerCentres|playerCentres|ownerMotion/);
      expect(source, file).not.toMatch(
        /Math\.hypot\([^;]{0,80}(own|mine|owner|mineAt)\.(left|top) \+ (own|mine|owner|mineAt)\.(width|height) \/ 2/
      );
    }
  });
});

describe('a wager with no clear spot never costs a player', () => {
  const grid = (x0: number, x1: number, y0: number, y1: number, w: number, h: number) => {
    const out: ReturnType<typeof at>[] = [];
    for (let y = y0; y + h <= y1; y += 3)
      for (let x = x0; x + w <= x1; x += 3) out.push(at(x, y, w, h));
    return out;
  };

  it('finds the only way three markers fit side by side', () => {
    // A top chair's puck and chips and the next chair's bet in one strip.
    const options = [
      grid(231, 334, 279, 338, 28, 28),
      grid(223, 334, 283, 338, 71, 37),
      grid(283, 390, 281, 338, 48, 30),
    ];
    const packed = packProtectedWagers(options)!;
    expect(packed).not.toBeNull();
    packed.forEach((box, i) => {
      expect(options[i]).toContainEqual(box);
      packed.slice(i + 1).forEach((other) => expect(wagerBoxesOverlap(box, other)).toBe(false));
    });
  });

  it('says so when they cannot fit, and stays fast on a full table', () => {
    const cell = grid(0, 40, 0, 40, 38, 38);
    expect(packProtectedWagers([cell, cell])).toBeNull();
    expect(packProtectedWagers([[], cell])).toBeNull();
    // Its own processor time, best of three: a busy machine once made it 2,057 ms of waiting.
    const costs = [1, 2, 3].map(() => {
      const before = process.cpuUsage();
      packProtectedWagers(Array.from({ length: 18 }, () => grid(0, 300, 0, 200, 60, 40)));
      const spent = process.cpuUsage(before);
      return (spent.user + spent.system) / 1000;
    });
    expect(Math.min(...costs)).toBeLessThan(2_000);
  });

  it('covers as little as it can when nothing is clear', () => {
    const chips = at(100, 100, 60, 30);
    const [first, second] = greedyProtectedWagers([
      [chips],
      [at(110, 100, 28, 28), at(150, 120, 28, 28)],
    ]);
    expect(first).toEqual(chips);
    expect(second).toEqual(at(150, 120, 28, 28));
  });

  it('gives up lettering and margin, never the button or the lane', () => {
    const hook = read('src/hooks/useProtectedCardLayout.ts');
    // The masthead is never a wall again, on any ring.
    expect(hook).toMatch(/const printing = brandBoxes;/);
    // The exact search of his own felt runs before anything may be covered.
    expect(hook.indexOf('packProtectedWagers(entries')).toBeGreaterThan(0);
    expect(hook.indexOf('packProtectedWagers(entries')).toBeLessThan(
      hook.indexOf('greedyProtectedWagers(\n')
    );
    // The button leaves its player's bet and puck a lane when it is put down.
    expect(hook).toMatch(/owned\(restX, restY\) && leavesOwnersLane\(rest\)/);
    // A right-side puck stands on its own player's side of the chips.
    expect(read('src/components/table/SeatSlot.css')).toMatch(
      /\.seat--cards-right:not\(\.seat--hero\) \.seat__wager-group:has\(\.seat__allin-puck\) \{\s*flex-direction: row-reverse;/
    );
  });

  it('is checked where a player would see it', () => {
    expect(read('tests/live-turn/phone-table-layout.pw.ts')).toMatch(/misreadWagers/);
    expect(read('.github/workflows/ci.yml')).toMatch(
      /tests\/live-turn\/phone-table-layout\.pw\.ts/
    );
    const live = read('tests/e2e/support/mobileLiveTableLayout.ts');
    expect(live).toMatch(/Bet Reads As Another Player/);
    expect(live).toMatch(
      /element\.closest\('\.seat'\)\?\.querySelector\(':scope > \.seat__info'\)/
    );
  });
});
