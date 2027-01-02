/**
 * THE DESKTOP TABLE LAW (2026-12-17).
 *
 * A player reported two desktop glitches on 2026-12-16: a bet that covered the
 * stack behind it, and full-ring side chairs pulled half onto the felt ("the
 * layout glitch is back"). Both were fixed in #13496. This law exists because
 * of why they shipped, not only what they were:
 *
 *   1. Phones have had a rail law since November (10.7c, #10796, #11058,
 *      #11804). Every one of those rules was scoped to phone and tablet
 *      widths, so the desktop full ring never had one. Its chairs were placed
 *      by the old 8% / 10.5% centres, which put the inboard half of a
 *      full-size plate in the betting lane, and the desktop wager pass moved a
 *      bet away from a note marker or a HUD box but never away from a stack.
 *   2. The browser fixture that measures the desktop table assembled its own
 *      fitSeatToViewport call and passed `desktopRail` itself, while the live
 *      table had to remember to. Removing the flag from the live table left
 *      every browser check green (measured 2026-12-17). A fixture that copies
 *      production wiring tests the copy.
 *
 * So:
 *   - every caller places chairs through fitTableSeats, whose flags are all
 *     required, and none calls fitSeatToViewport itself;
 *   - the live table passes the real desktop eligibility as `desktopRail`;
 *   - on every desktop full ring (7 to 10 seats) the side chairs' inner plate
 *     edge sits on the painted rail, the two columns mirror each other, and
 *     the top caps stay above the felt;
 *   - clearWagerPosition never answers with a spot that still touches a stack
 *     plate when it moved the wager at all, and always finds open felt when
 *     open felt exists.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FELT_WINDOW,
  fitTableSeats,
  isHeroSeat,
  seatPodPx,
  type Pos,
} from '../src/components/table/tableGeometry';
import { seatLayoutFor } from '../src/lib/tableSeatGeometry';
import { clearWagerPosition } from '../src/lib/protectedWagerPlacement';
import type { CardBox } from '../src/lib/protectedCardPlacement';

const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

/** Deterministic generator so a failure names a reproducible case. */
function rng(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const SEAT_CALLERS = [
  'src/pages/TablePage.tsx',
  'src/components/replay/SharedTableStage.tsx',
  'tests/e2e/support/portraitRailScene.tsx',
  'tests/e2e/support/thePostItSeat/scene.tsx',
];

describe('one placement for every table, live or fixture', () => {
  for (const path of SEAT_CALLERS)
    it(`${path} places its chairs through fitTableSeats only`, () => {
      const source = read(path);
      expect(source).toMatch(/\bfitTableSeats\(\{/);
      expect(source).not.toMatch(/\bfitSeatToViewport\(/);
    });

  it('the live table passes its real desktop eligibility as desktopRail', () => {
    const source = read('src/pages/TablePage.tsx');
    const call = source.slice(source.indexOf('fitTableSeats({'));
    expect(call.slice(0, call.indexOf('});'))).toMatch(/desktopRail:\s*desktopFit\.fit\.eligible,/);
    expect(call.slice(0, call.indexOf('});'))).toMatch(/heroSeated:\s*heroAtTable,/);
  });
});

type Case = { seats: number; w: number; h: number; stage: number; tournament: boolean };

function desktopCases(count: number): Case[] {
  const next = rng(20261217);
  const cases: Case[] = [];
  for (let i = 0; i < count; i++) {
    // Measured desktop canvases run from ~380px (a 1024 window with the
    // tournament dock open) to ~720px (a 2560 monitor); the upright oval is
    // taller than wide.
    const w = Math.round(380 + next() * 340);
    cases.push({
      seats: 7 + Math.floor(next() * 4),
      w,
      h: Math.round(w * (1.35 + next() * 0.45)),
      stage: Math.round(Math.max(1024, w * 2.2) + next() * 900),
      tournament: next() < 0.5,
    });
  }
  return cases;
}

function place(c: Case, desktopRail: boolean, heroSeated = true) {
  const ring = seatLayoutFor(c.seats);
  const left = (c.stage - c.w) / 2;
  const positions = fitTableSeats({
    ring,
    isHero: isHeroSeat,
    canvas: { w: c.w, h: c.h },
    stageWidthPx: c.stage,
    canvasLeftPx: left,
    portraitViewport: false,
    desktopRail,
    heroSeated,
    landscape: false,
    tournament: c.tournament,
    outboardSideLanes: false,
    portraitTaper: undefined,
    headsUpRail: false,
  });
  const pods = ring.map((pos) =>
    seatPodPx(c.stage, isHeroSeat(pos), c.w, {
      seats: c.seats,
      canvasHeightPx: c.h,
      tournament: c.tournament,
      portraitViewport: false,
      landscape: false,
    })
  );
  return { ring, positions, pods };
}

/** Pixels between a side chair's inner plate edge and the painted rail. */
function railGaps(c: Case, desktopRail: boolean) {
  const { ring, positions, pods } = place(c, desktopRail);
  const feltLeft = (FELT_WINDOW.left / 100) * c.w;
  const feltRight = ((FELT_WINDOW.left + FELT_WINDOW.width) / 100) * c.w;
  return ring.flatMap((slot: Pos, i) => {
    if (slot.y < 20 || slot.y >= 100) return [];
    const centre = (positions[i].x / 100) * c.w;
    const inner =
      slot.x < 50 ? centre + pods[i].w / 2 - feltLeft : feltRight - (centre - pods[i].w / 2);
    return [{ slot, x: positions[i].x, y: positions[i].y, gap: inner }];
  });
}

describe('every desktop full ring keeps its side chairs on the rail', () => {
  const cases = desktopCases(600);

  // The painted window is 13.3% from the left and 13.5% from the right, and
  // the two columns mirror each other, so the right column may stand up to
  // 0.2% of the canvas (1.5px on the widest measured canvas) outboard.
  it('the inner plate edge of every side chair meets the painted rail', () => {
    const failures = cases.flatMap((c) =>
      railGaps(c, true)
        .filter(({ gap }) => Math.abs(gap) > 1 + 0.002 * c.w)
        .map(({ slot, gap }) => ({ ...c, slot, gap: Math.round(gap * 10) / 10 }))
    );
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('the left and right columns mirror each other', () => {
    for (const c of cases) {
      const side = railGaps(c, true);
      for (const chair of side) {
        const twin = side.find((o) => o.slot.y === chair.slot.y && o.slot.x === 100 - chair.slot.x);
        if (twin) expect(Math.abs(chair.x - (100 - twin.x)), JSON.stringify(c)).toBeLessThan(0.01);
      }
    }
  });

  // Dan 2026-12-30, a live nine-max tournament: the corner player's portrait
  // touched the name box above it. Measured there, a full portrait (158px) and
  // its name box (47px) take 25 points of the 820px ring; the ring's own
  // stations are only 24.5 apart. seatPodPx cannot see this: it models the
  // layout pod, not the enlarged portrait drawn over it.
  it('nine-max side players clear each other, portrait and all', () => {
    const PAINTED_POD_POINTS = 25;
    const AIR_POINTS = 2;
    for (const c of cases.filter(({ seats }) => seats === 9)) {
      for (const heroSeated of [true, false]) {
        const { ring, positions } = place(c, true, heroSeated);
        for (const left of [true, false]) {
          const at = (y: number) =>
            positions[ring.findIndex((s) => s.x < 50 === left && s.y === y)].y;
          const label = JSON.stringify({ ...c, heroSeated });
          expect(at(58) - at(25), label).toBeGreaterThanOrEqual(PAINTED_POD_POINTS + AIR_POINTS);
          expect(at(82.5) - at(58), label).toBeGreaterThanOrEqual(PAINTED_POD_POINTS + AIR_POINTS);
          // Still above the bottom player's own station.
          expect(at(82.5), label).toBeLessThan(100);
        }
      }
    }
    expect(82.5 - 58, 'teeth: the ring itself is the defect').toBeLessThan(PAINTED_POD_POINTS);
  });

  // Dan 2027-01-02, a table he was watching: bring the corner players down so
  // the middle players come down off the avatars above them. Seated, the
  // player's own hole cards lie under the right corner: at 87 they covered
  // that player's stack at every desktop size measured.
  it('the lower nine-max chairs come down when watching and clear the hole cards when seated', () => {
    for (const c of cases.filter(({ seats }) => seats === 9)) {
      const ys = (heroSeated: boolean) => {
        const { ring, positions } = place(c, true, heroSeated);
        const y = (slot: number) => positions[ring.findIndex((s) => s.y === slot)].y;
        return { middle: y(58), corner: y(82.5) };
      };
      expect(ys(false).middle).toBeGreaterThan(58);
      expect(ys(false).corner).toBeGreaterThan(87);
      expect(ys(true).corner).toBeLessThanOrEqual(83.5);
    }
  });

  // A top chair stands above the felt whenever the canvas has room for its
  // pod there. On the shortest tournament canvases it does not, and the chair
  // then stands as high as the stage allows (y 0) rather than being clipped
  // under the tab bar; it never sits lower than that.
  it('top chairs stand above the felt, or as high as the stage allows', () => {
    for (const c of cases) {
      const { ring, positions, pods } = place(c, true);
      ring.forEach((slot, i) => {
        if (slot.y >= 20) return;
        const reach = ((pods[i].h / 2 - 2) * 100) / c.h;
        const label = JSON.stringify({ ...c, slot });
        if (FELT_WINDOW.top - reach >= 0)
          expect(positions[i].y + reach, label).toBeLessThanOrEqual(FELT_WINDOW.top + 0.01);
        else expect(positions[i].y, label).toBe(0);
      });
    }
  });

  it('has teeth: without the rail flag the old centres put chairs on the felt', () => {
    const onFelt = cases.filter((c) => railGaps(c, false).some(({ gap }) => gap > 1));
    expect(onFelt.length).toBeGreaterThan(cases.length / 2);
  });
});

describe('a wager that moves never lands on a stack', () => {
  const box = (left: number, top: number, width: number, height: number): CardBox => ({
    left,
    top,
    width,
    height,
  });
  const touches = (a: CardBox, b: CardBox, air: number) =>
    a.left < b.left + b.width + air / 2 &&
    a.left + a.width > b.left - air / 2 &&
    a.top < b.top + b.height + air / 2 &&
    a.top + a.height > b.top - air / 2;

  it('answers the resting spot or a spot clear of every plate', () => {
    const next = rng(13496);
    const canvas = box(0, 0, 1000, 800);
    for (let i = 0; i < 4000; i++) {
      const plates = Array.from({ length: 1 + Math.floor(next() * 9) }, () =>
        box(next() * 900, next() * 740, 60 + next() * 80, 30 + next() * 30)
      );
      // Amounts from "5" to "10,000,000" and an ALL IN tag set the width.
      const rest = box(next() * 900, next() * 760, 24 + next() * 96, 18 + next() * 22);
      const air = 1 + next() * 4;
      const result = clearWagerPosition(rest, plates, [], canvas, air);
      if (result === rest) continue;
      const covered = plates.filter((p) => touches(result, p, air));
      expect(covered, JSON.stringify({ i, rest, plates, air, result })).toEqual([]);
    }
  });

  it('always finds open felt when open felt exists beside the stack', () => {
    const next = rng(42);
    const canvas = box(0, 0, 1000, 800);
    for (let i = 0; i < 2000; i++) {
      const plate = box(300 + next() * 300, 250 + next() * 250, 60 + next() * 80, 30 + next() * 30);
      const rest = box(
        plate.left + next() * plate.width * 0.8,
        plate.top + next() * plate.height * 0.8,
        24 + next() * 96,
        18 + next() * 22
      );
      const result = clearWagerPosition(rest, [plate], [], canvas, 3);
      expect(result, JSON.stringify({ i, rest, plate })).not.toBe(rest);
      expect(touches(result, plate, 3)).toBe(false);
    }
  });
});
