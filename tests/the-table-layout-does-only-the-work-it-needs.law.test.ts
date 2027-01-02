/**
 * LAW: THE TABLE LAYOUT DOES ONLY THE WORK IT NEEDS.
 *
 * On 2026-12-23 to 12-25, 31, 19 and 11 players a day on Android phones watched
 * their table stop for seconds ("Table Display Fell Behind The Engine"). The
 * browser named the frame: useProtectedCardLayout's pass, median 1.2 to 2.6 s,
 * up to 27 s. Two thirds of the slowest pass was chooseMobileAvatarPaint, which
 * worked out how much of EVERY obstacle the portrait already covered before
 * asking whether it came near any of them: hundreds of alpha runs against
 * thousands, for every size tried. The rest was mostly the wager slots: every
 * slot on the felt was measured against the whole table before asking whether it
 * was that player's at all.
 *
 * Both now ask the cheap question first. The answers are the same, which is the
 * other half of this law: a faster pass that moves a portrait or a bet is a
 * regression (CLAUDE.md 10.7c).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { placeProtectedCardRow, type CardBox } from '../src/lib/protectedCardPlacement';
import {
  chooseMobileAvatarPaint,
  type PaintBox,
} from '../src/components/table/mobileAvatarEnlargement';

/** A small seeded generator: the same cases on every machine. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A decoded portrait: one alpha run per row, like a real head and shoulders. */
function portrait(left: number, top: number, rows: number, random: () => number): PaintBox[] {
  return Array.from({ length: rows }, (_, row) => {
    const half = 14 + 26 * Math.sin((Math.PI * (row + 4)) / (rows + 8)) + random() * 3;
    return { left: left - half, top: top + row, width: 2 * half, height: 1 };
  });
}

const felt = { left: 40, top: 120, width: 520, height: 900 };
const viewport = { left: 0, top: 0, width: 600, height: 1298 };

function cases() {
  const random = seeded(20261225);
  return Array.from({ length: 400 }, (_, n) => {
    const x = 90 + random() * 420;
    const y = 120 + random() * 900;
    const rows = 40 + Math.floor(random() * 60);
    const parts = portrait(x, y, rows, random);
    const obstacles = [
      ...Array.from({ length: 14 }, () => ({
        box: {
          left: x - 160 + random() * 300,
          top: y - 140 + random() * 260,
          width: 10 + random() * 90,
          height: 8 + random() * 40,
        },
        ownLayer: random() < 0.3,
      })),
      ...portrait(x + 90 + random() * 80, y - 30 + random() * 60, 50, random).map((box) => ({
        box,
        ownLayer: false,
      })),
    ];
    const scale = 1 + Math.floor(random() * 30) / 20;
    const profile = n % 4 === 0 ? undefined : { scale, px: 0, py: 1 };
    return { parts, obstacles, scale, profile, x, y, rows };
  });
}

describe('the table layout does only the work it needs', () => {
  it('chooses exactly the sizes and places it chose before it was made faster', () => {
    const answers = cases().map(({ parts, obstacles, scale, profile, x, y, rows }) => {
      const choice = chooseMobileAvatarPaint(
        parts,
        [x, y + rows],
        y + rows,
        obstacles,
        felt,
        viewport,
        profile ? scale : 2.5,
        Infinity,
        profile
      );
      return [choice.scale, choice.x, choice.y, choice.parts.length].map(String).join(',');
    });
    // Both kinds of answer are in the sample, or the hash would prove little.
    expect(answers.filter((a) => a.startsWith('1,')).length).toBeGreaterThan(40);
    expect(answers.filter((a) => !a.startsWith('1,')).length).toBeGreaterThan(40);
    expect(createHash('sha256').update(answers.join('\n')).digest('hex')).toBe(
      '7403655389477da7d60478c838aaedd0a193c65dc0a6d1f4ff06294712be4c5b'
    );
  });

  it('never measures the portrait against a display it does not reach', () => {
    const random = seeded(7);
    let reads = 0;
    const counted = portrait(300, 600, 250, random).map((part) => ({
      left: part.left,
      get top() {
        reads++;
        return part.top;
      },
      width: part.width,
      height: part.height,
    }));
    // Eight neighbours of 250 alpha runs each, none within reach.
    const obstacles = Array.from({ length: 8 }, (_, seat) =>
      portrait(60 + (seat % 2) * 480, 40 + seat * 20, 250, random).map((box) => ({
        box: { ...box, top: box.top > 400 ? 380 : box.top },
        ownLayer: false,
      }))
    ).flat();
    const choice = chooseMobileAvatarPaint(
      counted,
      [300, 850],
      850,
      obstacles,
      felt,
      viewport,
      1.2,
      Infinity,
      { scale: 1.2, px: 0, py: 1 }
    );
    expect(choice.scale).toBe(1.2);
    // A few looks per run to build the grown portrait. The old code took 4,006.
    expect(reads / counted.length).toBeLessThan(30);
  });

  it('asks whether a wager slot is its player’s before measuring it against the table', () => {
    const hook = readFileSync(join(__dirname, '../src/hooks/useProtectedCardLayout.ts'), 'utf8');
    const own = hook.indexOf(
      'const ownSlots = placed.filter((slot) => ownedBy(slot) && offered(slot));'
    );
    const clear = hook.indexOf('const clearOfTable = ownSlots.filter(');
    expect(own).toBeGreaterThan(0);
    expect(clear).toBeGreaterThan(own);
    // The lists only a failed allocation reads are built only when it fails.
    expect(hook).toContain('least: () =>');
    expect(hook).toContain('get laneCandidates()');
  });

  /* 2027-01-02: half of a showdown's pass was the search for a lane for each
     shown hand, asking every box on the table about every spot. */
  it('finds every shown hand the lane the plain search finds, reading each box once', () => {
    /** The search as it was written first: every spot against every box. */
    const plain = (
      row: CardBox,
      boxes: CardBox[],
      bounds: CardBox,
      gap: number,
      accept: (box: CardBox) => boolean
    ) => {
      const xs = [row.left, bounds.left, bounds.left + bounds.width - row.width];
      const ys = [row.top, bounds.top, bounds.top + bounds.height - row.height];
      for (const box of boxes) {
        xs.push(box.left - row.width - gap, box.left + box.width + gap);
        ys.push(box.top - row.height - gap, box.top + box.height + gap);
      }
      const fits = (box: CardBox) =>
        box.left >= bounds.left &&
        box.top >= bounds.top &&
        box.left + box.width <= bounds.left + bounds.width &&
        box.top + box.height <= bounds.top + bounds.height &&
        boxes.every(
          (b) =>
            !(
              box.left < b.left + b.width + gap &&
              box.left + box.width + gap > b.left &&
              box.top < b.top + b.height + gap &&
              box.top + box.height + gap > b.top
            )
        ) &&
        accept(box);
      if (fits(row)) return row;
      let best: CardBox | null = null;
      let distance = Infinity;
      for (const left of new Set(xs))
        for (const top of new Set(ys)) {
          const next = Math.hypot(left - row.left, top - row.top);
          if (next >= distance) continue;
          const candidate = { ...row, left, top };
          if (fits(candidate)) {
            best = candidate;
            distance = next;
          }
        }
      return best;
    };
    const random = seeded(20270102);
    const bounds = { left: 0, top: 30, width: 600, height: 1050 };
    const seen = { home: 0, moved: 0, none: 0 };
    let reads = 0;
    let boxes = 0;
    for (let n = 0; n < 600; n++) {
      const row = {
        left: random() * 520,
        top: 30 + random() * 980,
        width: 60 + random() * 160,
        height: 50 + random() * 50,
      };
      const count = n % 3 === 0 ? 3 : 20 + Math.floor(random() * 60);
      const table = Array.from({ length: count }, () => ({
        // Whole pixels now and then, so edges meet exactly and spots tie.
        left: n % 2 ? Math.round(random() * 560) : random() * 560,
        top: n % 2 ? Math.round(random() * 1020) : random() * 1020,
        width: 20 + random() * (n % 5 === 0 ? 300 : 90),
        height: 10 + random() * (n % 5 === 0 ? 300 : 70),
      }));
      const half = n % 4 === 0 ? 300 : 600;
      const accept = (box: CardBox) => box.left + box.width / 2 <= half;
      const counted = table.map((box) => ({
        get left() {
          reads++;
          return box.left;
        },
        top: box.top,
        width: box.width,
        height: box.height,
      }));
      boxes += count;
      const gap = [0, 3, 4][n % 3];
      const expected = plain(row, table, bounds, gap, accept);
      expect(placeProtectedCardRow(row, counted, bounds, gap, accept)).toEqual(expected);
      seen[!expected ? 'none' : expected === row ? 'home' : 'moved']++;
    }
    // Every kind of answer is in the sample, or equality would prove little.
    for (const [kind, times] of Object.entries(seen)) expect(times, kind).toBeGreaterThan(10);
    expect(reads / boxes, 'reads of one box').toBeLessThanOrEqual(2);
  });
});
