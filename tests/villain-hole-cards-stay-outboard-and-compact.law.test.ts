/**
 * LAW: Opponent face-down hole cards ALWAYS sit outboard (left of left-side seats,
 * right of right-side and top-center seats), stay compact at the PokerBros
 * rosette ratio (0.346 × avatar, 17px floor), and NEVER touch the table felt.
 *
 * Owner direction (Dan, 2026-12-13):
 *   "THE VILLAIN HOLE CARD LOCATIONS HAS REGRESSED AND SWITCHED. CARDS SHOULD
 *    BE ON THE OPPOSITE SIDES, THEY SHOULD BE TO THE RIGHT OF THE PLAYERS NAME
 *    AND CHIP BOX WHEN THEY ARE ON THE RIGHT SIDE OF THE TABLE, AND ON THE LEFT
 *    SIDE OF THE BOX WHEN THEY ARE ON THE LEFT SIDE. ... AND THEY ARE FAR TOO
 *    BIG. NOW SEE THE 'POKERBROS' EXAMPLE OF WHERE THE CARDS SHOULD BE LOCATED
 *    AND THE SIZE THEY SHOULD BE. THE CARDS SHOULD NEVER BE 'TOUCHING THE
 *    TABLE' EVER."
 *
 * Why this broke previously:
 *   1. PR #10725 (2026-11-13) added a 481–640px portrait media block in
 *      SeatSlot.css that swapped `.seat--cards-left` to `left:` (inboard onto
 *      the felt) and `.seat--cards-right` to `right:` (inboard onto the felt).
 *   2. PR #13216 / #13291 / #13310 (2026-12-11..12) copied that inboard flip
 *      onto all desktop media blocks (`>=769px`, short fine-pointer desktop,
 *      and `.table-page--desktop-stage` split-screen), SharedTableStage.css,
 *      and useProtectedCardLayout.ts (`desktopInwardFans` / `placeHiddenFans`).
 *   3. PR #13327 (2026-12-13) inflated opponent face-down `--vh-card-h` to
 *      `max(38px, 0.56 * avatar)` and `max(46px, 0.66 * avatar)` in both
 *      SeatSlot.css and TablePage.css.
 *   4. Earlier tests only checked the un-nested base rule in SeatSlot.css and
 *      missed higher-specificity `@media` / `.table-page` overrides.
 *
 * This law parses EVERY CSS block (including nested `@media` / `@supports`)
 * across all table stylesheets, verifies JS layout hooks and `placeHiddenFans`,
 * and proves geometrically across every seat ring (2..10-max) that villain
 * face-down cards stay outboard, compact, and clear of the table felt.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DRAWABLE_SEAT_RINGS, seatCardSide } from '../src/lib/tableSeatGeometry';
import { hiddenFanReservations } from '../src/components/table/mobileAvatarReservations';
import { FELT_WINDOW } from '../src/components/table/tableGeometry';
import { placeHiddenFans } from '../src/lib/protectedCardPlacement';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

interface CssRule {
  file: string;
  context: string;
  selector: string;
  body: string;
}

/**
 * Brace-balanced CSS rule parser that preserves nested `@media` / `@supports`
 * context so overrides inside media queries can never evade inspection.
 */
function parseAllCssRules(file: string, rawCss: string): CssRule[] {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];

  function walk(input: string, context: string): void {
    let i = 0;
    const len = input.length;
    while (i < len) {
      while (i < len && /[\s;]/.test(input[i])) i++;
      if (i >= len) break;

      const headerStart = i;
      while (i < len && input[i] !== '{' && input[i] !== ';') i++;
      if (i >= len) break;
      if (input[i] === ';') {
        i++;
        continue;
      }

      const header = input.slice(headerStart, i).trim().replace(/\s+/g, ' ');
      let depth = 1;
      const bodyStart = i + 1;
      i++;
      while (i < len && depth > 0) {
        if (input[i] === '{') depth++;
        else if (input[i] === '}') depth--;
        i++;
      }
      const body = input.slice(bodyStart, i - 1);

      function splitSelectors(header: string): string[] {
        const parts: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < header.length; i++) {
          const ch = header[i];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
          else if (ch === ',' && depth === 0) {
            const part = header.slice(start, i).trim();
            if (part) parts.push(part);
            start = i + 1;
          }
        }
        const tail = header.slice(start).trim();
        if (tail) parts.push(tail);
        return parts;
      }

      if (
        header.startsWith('@media') ||
        header.startsWith('@supports') ||
        header.startsWith('@layer')
      ) {
        walk(body, context ? `${context} > ${header}` : header);
      } else if (!header.startsWith('@')) {
        for (const cleanSel of splitSelectors(header)) {
          rules.push({ file, context: context || 'root', selector: cleanSel, body });
        }
      }
    }
  }

  walk(css, '');
  return rules;
}

const TABLE_STYLESHEETS = [
  'src/components/table/SeatSlot.css',
  'src/pages/TablePage.css',
  'src/components/replay/SharedTableStage.css',
  'src/components/table/TableVisualHotfix.css',
];

const ALL_RULES: CssRule[] = TABLE_STYLESHEETS.flatMap((file) =>
  parseAllCssRules(file, read(file))
);

function isRevealedSelector(selector: string): boolean {
  return selector.replace(/:not\([^)]*\)/g, '').includes('seat__cards--revealed');
}

function isOpponentCardsSelector(selector: string): boolean {
  return selector.includes('seat__cards--opponent');
}

function isCardChildSelector(selector: string): boolean {
  return /\.seat__card(?![a-zA-Z0-9_-])/.test(selector);
}

function extractDecl(body: string, prop: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `(?:^|[;\\s])${prop.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*([^;]+)`,
    'g'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

describe('LAW: villain face-down hole cards stay strictly outboard, compact, and clear of the table', () => {
  it('never flips left-side villain face-down cards inboard (to the right) in any stylesheet or media query', () => {
    const violations: string[] = [];
    for (const rule of ALL_RULES) {
      if (!rule.selector.includes('.seat--cards-left')) continue;
      if (!isOpponentCardsSelector(rule.selector)) continue;
      if (isRevealedSelector(rule.selector)) continue;

      const leftDecls = extractDecl(rule.body, 'left');
      const dirDecls = extractDecl(rule.body, '--vh-dir');

      for (const val of leftDecls) {
        if (val !== 'auto') {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets left: ${val} (inboard flip!)`
          );
        }
      }
      for (const val of dirDecls) {
        if (val === '1' || val === '+1') {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets --vh-dir: ${val} (inboard splay!)`
          );
        }
      }
    }
    expect(violations, 'Left-side villain cards must NEVER flip inboard onto the table').toEqual(
      []
    );
  });

  it('never flips right-side villain face-down cards inboard (to the left) in any stylesheet or media query', () => {
    const violations: string[] = [];
    for (const rule of ALL_RULES) {
      if (!rule.selector.includes('.seat--cards-right')) continue;
      if (!isOpponentCardsSelector(rule.selector)) continue;
      if (isRevealedSelector(rule.selector)) continue;

      const rightDecls = extractDecl(rule.body, 'right');
      const dirDecls = extractDecl(rule.body, '--vh-dir');

      for (const val of rightDecls) {
        if (val !== 'auto') {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets right: ${val} (inboard flip!)`
          );
        }
      }
      for (const val of dirDecls) {
        if (val === '-1') {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets --vh-dir: ${val} (inboard splay!)`
          );
        }
      }
    }
    expect(violations, 'Right-side villain cards must NEVER flip inboard onto the table').toEqual(
      []
    );
  });

  it('preserves the canonical outboard PokerBros anchors on .seat--cards-left and .seat--cards-right', () => {
    const seatRules = ALL_RULES.filter((r) => r.file === 'src/components/table/SeatSlot.css');
    const rightRule = seatRules.find(
      (r) => r.context === 'root' && r.selector === '.seat--cards-right .seat__cards--opponent'
    );
    const leftRule = seatRules.find(
      (r) => r.context === 'root' && r.selector === '.seat--cards-left .seat__cards--opponent'
    );
    expect(
      rightRule,
      'base .seat--cards-right .seat__cards--opponent rule must exist'
    ).toBeTruthy();
    expect(leftRule, 'base .seat--cards-left .seat__cards--opponent rule must exist').toBeTruthy();

    expect(extractDecl(rightRule!.body, 'left')[0]).toContain('--seat-avatar-size');
    expect(extractDecl(rightRule!.body, 'left')[0]).toContain('--vh-overlap');
    expect(extractDecl(rightRule!.body, 'right')[0]).toBe('auto');

    expect(extractDecl(leftRule!.body, 'right')[0]).toContain('--seat-avatar-size');
    expect(extractDecl(leftRule!.body, 'right')[0]).toContain('--vh-overlap');
    expect(extractDecl(leftRule!.body, 'left')[0]).toBe('auto');
    expect(extractDecl(leftRule!.body, '--vh-dir')[0]).toBe('-1');
  });

  it('keeps face-down opponent cards compact at PokerBros rosette size (<= 0.36x avatar, <= 20px floor) across every stylesheet and breakpoint', () => {
    const violations: string[] = [];
    for (const rule of ALL_RULES) {
      if (!isOpponentCardsSelector(rule.selector)) continue;
      if (isRevealedSelector(rule.selector)) continue;
      if (isCardChildSelector(rule.selector)) continue;

      const cardHDecls = extractDecl(rule.body, '--vh-card-h');
      for (const val of cardHDecls) {
        const floorMatch = val.match(/max\(\s*(\d+(?:\.\d+)?)px/);
        if (floorMatch && Number(floorMatch[1]) > 20) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} inflates --vh-card-h floor to ${floorMatch[1]}px (> 20px): ${val}`
          );
        }
        const multMatch = val.match(/\*\s*(\d+(?:\.\d+)?)/);
        if (multMatch && Number(multMatch[1]) > 0.36) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} inflates --vh-card-h multiplier to ${multMatch[1]} (> 0.36): ${val}`
          );
        }
      }
    }
    expect(
      violations,
      'Face-down villain cards must NEVER be inflated beyond PokerBros size'
    ).toEqual([]);
  });

  it('never swaps the Post-It note marker onto the outboard shoulder inside any @media block', () => {
    const seatRules = ALL_RULES.filter((r) => r.file === 'src/components/table/SeatSlot.css');
    const swappedNoteRules = seatRules.filter(
      (r) =>
        r.context !== 'root' &&
        (r.selector.includes('.seat--cards-left') || r.selector.includes('.seat--cards-right')) &&
        (r.body.includes('--sp-note-left') || r.body.includes('--sp-note-right'))
    );
    expect(
      swappedNoteRules.map((r) => `${r.context} ${r.selector}`),
      'Post-It note marker stays on the opposite (inboard) shoulder at every viewport'
    ).toEqual([]);
  });

  it('keeps JS layout hooks free of desktop/portrait inward-fan overrides and hardens placeHiddenFans against inboard drift', () => {
    const layoutHook = read('src/hooks/useProtectedCardLayout.ts');
    const mobileEnlarge = read('src/components/table/mobileAvatarEnlargement.ts');

    expect(layoutHook).not.toContain('desktopInwardFans');
    expect(layoutHook).not.toContain('desktopFineShortInwardFans');
    expect(layoutHook).not.toContain('placeHiddenFans(');
    expect(mobileEnlarge).not.toMatch(/inward:\s*crownCaption/);

    // Even if placeHiddenFans is called directly on a real seat carrying
    // `.seat--cards-left` or `.seat--cards-right`, it must NEVER push the closed
    // fan inboard toward the table felt.
    for (const side of ['left', 'right'] as const) {
      const page = document.createElement('div');
      page.innerHTML =
        `<div class="seat seat--cards-${side}">` +
        '<div class="seat__info"></div>' +
        '<div class="seat__cards--opponent"><div class="seat__card"></div></div>' +
        '</div>';
      const plate = page.querySelector<HTMLElement>('.seat__info')!;
      const fan = page.querySelector<HTMLElement>('.seat__cards--opponent')!;
      const card = fan.firstElementChild as HTMLElement;
      // Place an obstacle overlapping from the outboard edge so an unconstrained
      // solver would try to shove the fan inboard (rightward for left seats, leftward for right seats).
      const startLeft = side === 'left' ? 40 : 440;
      plate.getBoundingClientRect = () => new DOMRect(side === 'left' ? 10 : 450, 200, 40, 40);
      card.getBoundingClientRect = () =>
        new DOMRect(
          startLeft + (parseFloat(fan.style.getPropertyValue('--sp-fan-clear-x')) || 0),
          205 + (parseFloat(fan.style.getPropertyValue('--sp-fan-clear-y')) || 0),
          16,
          24
        );
      placeHiddenFans(page, page, new DOMRect(0, 0, 520, 900), 1);
      const dx = parseFloat(fan.style.getPropertyValue('--sp-fan-clear-x')) || 0;
      if (side === 'left') {
        expect(dx, 'left-side fan must NEVER shift rightward (inboard)').toBeLessThanOrEqual(0);
      } else {
        expect(dx, 'right-side fan must NEVER shift leftward (inboard)').toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('proves geometrically across every seat ring (2..10-max) that outboard villain cards stay on the outer side and never touch the table felt', () => {
    const tableW = 480;
    const tableH = Math.round(tableW / 0.605); // canonical portrait felt aspect
    const avatarSize = 76;
    const seatWidth = 115;
    const plateHeight = 46;
    const wrapOverlap = 6;
    const seatHeight = avatarSize + plateHeight - wrapOverlap;
    const feltLeft = (FELT_WINDOW.left / 100) * tableW;
    const feltRight = ((FELT_WINDOW.left + FELT_WINDOW.width) / 100) * tableW;
    const feltTop = (FELT_WINDOW.top / 100) * tableH;

    for (const [ringSize, positions] of Object.entries(DRAWABLE_SEAT_RINGS)) {
      for (let i = 1; i < positions.length; i++) {
        const pos = positions[i];
        const side = seatCardSide(pos.x, pos.y);
        const seatCenterX = (pos.x / 100) * tableW;
        const seatCenterY = (pos.y / 100) * tableH;
        const seatLeft = seatCenterX - seatWidth / 2;
        const seatTop = seatCenterY - seatHeight / 2;

        if (pos.x < 50) expect(side, `${ringSize}-max seat ${i + 1}`).toBe('left');
        else expect(side, `${ringSize}-max seat ${i + 1}`).toBe('right');

        for (const cardCount of [2, 4, 5, 6] as const) {
          const boxes = hiddenFanReservations({
            seatLeft,
            seatTop,
            seatWidth,
            avatarSize,
            wrapOverlap,
            scale: 1,
            side,
            inward: false,
            count: cardCount,
          });
          expect(boxes).toHaveLength(cardCount);

          const fanLeft = Math.min(...boxes.map((b) => b.left));
          const fanRight = Math.max(...boxes.map((b) => b.left + b.width));
          const fanBottom = Math.max(...boxes.map((b) => b.top + b.height));
          const fanCenterX = (fanLeft + fanRight) / 2;

          // Every seat's closed fan sits strictly on its outboard side of the seat center.
          if (side === 'left') {
            expect(
              fanCenterX,
              `${ringSize}-max seat ${i + 1} (${cardCount}-card) left-side fan must be left of center`
            ).toBeLessThan(seatCenterX);
            // Side-rail left seats (x <= 12) must sit strictly left of the felt window.
            if (pos.x <= 12) {
              expect(
                fanRight,
                `${ringSize}-max seat ${i + 1} (${cardCount}-card) left rail card must never touch felt`
              ).toBeLessThanOrEqual(feltLeft);
            }
          } else {
            expect(
              fanCenterX,
              `${ringSize}-max seat ${i + 1} (${cardCount}-card) right-side fan must be right of center`
            ).toBeGreaterThan(seatCenterX);
            // Side-rail right seats (x >= 88) must sit strictly right of the felt window.
            if (pos.x >= 88) {
              expect(
                fanLeft,
                `${ringSize}-max seat ${i + 1} (${cardCount}-card) right rail card must never touch felt`
              ).toBeGreaterThanOrEqual(feltRight);
            }
          }

          // Top-cap seats (y <= 10) sit above the top felt boundary, never touching the felt.
          if (pos.y <= 10) {
            expect(
              fanBottom,
              `${ringSize}-max seat ${i + 1} (${cardCount}-card) top-cap card must stay above felt`
            ).toBeLessThan(feltTop);
          }
        }
      }
    }

    // Also verify 6-max phone lower rail seats (shifted outward to clear 4/6-card Hero fans)
    // keep 2/4/5/6-card outboard fans completely inside a 600px viewport.
    for (const cardCount of [2, 4, 5, 6] as const) {
      const rightBoxes = hiddenFanReservations({
        seatLeft: 481.5,
        seatTop: 620,
        seatWidth: 112,
        avatarSize: 76,
        wrapOverlap: 6,
        scale: 1,
        side: 'right',
        inward: false,
        count: cardCount,
      });
      expect(
        Math.max(...rightBoxes.map((b) => b.left + b.width)),
        `6-max phone lower-right ${cardCount}-card fan must stay inside 600px viewport`
      ).toBeLessThanOrEqual(600);

      const leftBoxes = hiddenFanReservations({
        seatLeft: 6.5,
        seatTop: 620,
        seatWidth: 112,
        avatarSize: 76,
        wrapOverlap: 6,
        scale: 1,
        side: 'left',
        inward: false,
        count: cardCount,
      });
      expect(
        Math.min(...leftBoxes.map((b) => b.left)),
        `6-max phone lower-left ${cardCount}-card fan must stay inside 600px viewport`
      ).toBeGreaterThanOrEqual(0);
    }
  });
});
