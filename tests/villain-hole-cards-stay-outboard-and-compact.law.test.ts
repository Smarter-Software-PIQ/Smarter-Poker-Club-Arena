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
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { DRAWABLE_SEAT_RINGS, seatCardSide } from '../src/lib/tableSeatGeometry';
import { LANDSCAPE_SEAT_LAYOUTS } from '../src/lib/desktopLandscapeGeometry';
import { hiddenFanReservations } from '../src/components/table/mobileAvatarReservations';
import { FELT_WINDOW, LANDSCAPE_FELT_WINDOW } from '../src/components/table/tableGeometry';
import { placeHiddenFans } from '../src/lib/protectedCardPlacement';
import { placePhoneBounties } from '../src/components/table/boardClearance';
import {
  VILLAIN_CARD_AVATAR_RATIO,
  VILLAIN_CARD_COMPACT_TILE_MIN_HEIGHT_PX,
  VILLAIN_CARD_MIN_HEIGHT_PX,
} from '../src/components/table/villainFanSpec';
import { CARD_BACK_COMPACT_VERSION } from '../src/components/table/CardImage';
import {
  countReadyCashPlayers,
  CASH_SOLO_WAITING_DETAIL,
  shouldShowCashSoloWaitingNotice,
} from '../src/components/table/cashSoloWaitingNotice';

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
        header.startsWith('@layer') ||
        header.startsWith('@container') ||
        header.startsWith('@scope')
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

function discoverAllSrcCssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...discoverAllSrcCssFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      out.push(relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

// Auto-discover EVERY stylesheet under src/ so no new CSS file can ever sneak in
// an inboard villain-card flip or size inflation without being caught.
const ALL_SRC_STYLESHEETS = discoverAllSrcCssFiles(resolve(ROOT, 'src'));

const ALL_RULES: CssRule[] = ALL_SRC_STYLESHEETS.flatMap((file) =>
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
        const plainPx = val.match(/^\s*(\d+(?:\.\d+)?)px\s*$/);
        if (plainPx && Number(plainPx[1]) > 29) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets oversized literal --vh-card-h (${plainPx[1]}px > 29px): ${val}`
          );
        }
        const floorMatch = val.match(/(?:max|clamp)\(\s*(\d+(?:\.\d+)?)px/);
        if (floorMatch && Number(floorMatch[1]) > 20) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} inflates --vh-card-h floor to ${floorMatch[1]}px (> 20px): ${val}`
          );
        }
        const multRight = val.match(/\*\s*(\d+(?:\.\d+)?)/);
        const multLeft = val.match(/(\d+(?:\.\d+)?)\s*\*\s*var\(--seat-avatar/);
        const mult = multLeft ? Number(multLeft[1]) : multRight ? Number(multRight[1]) : null;
        if (mult !== null && mult > 0.36) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} inflates --vh-card-h multiplier to ${mult} (> 0.36): ${val}`
          );
        }
      }
      // Also guard direct pixel height inflation on closed opponent cards
      const directH = extractDecl(rule.body, 'height');
      for (const val of directH) {
        const px = val.match(/^\s*(\d+(?:\.\d+)?)px\s*$/);
        if (px && Number(px[1]) > 29) {
          violations.push(
            `${rule.file} [${rule.context}] ${rule.selector} sets oversized direct height (${px[1]}px > 29px): ${val}`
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

  it('keeps the closed fan outboard of a bounty pill even when all the free room is inboard', () => {
    // 2026-12-30: a side-rail phone seat has almost no room between its plate
    // and the screen edge, and the first bounty layout moved those backs onto the felt.
    for (const side of ['left', 'right'] as const) {
      const page = document.createElement('div');
      page.innerHTML =
        `<div class="seat seat--cards-${side}"><div class="seat__bounty">1,250</div>` +
        '<div class="seat__info"></div><div class="seat__cards--opponent"></div></div>';
      const seatLeft = side === 'left' ? 5 : 405;
      const size = (el: Element, w: number, h: number) => {
        Object.defineProperty(el, 'offsetWidth', { value: w });
        Object.defineProperty(el, 'offsetHeight', { value: h });
      };
      const fan = page.querySelector<HTMLElement>('.seat__cards--opponent')!;
      size(page.querySelector('.seat__bounty')!, 72, 26);
      size(fan, 30, 24);
      page.getBoundingClientRect = () => new DOMRect(0, 0, 520, 900);
      page.querySelector('.seat')!.getBoundingClientRect = () =>
        new DOMRect(seatLeft, 200, 110, 120);
      page.querySelector('.seat__info')!.getBoundingClientRect = () =>
        new DOMRect(seatLeft + 5, 270, 100, 46);
      placePhoneBounties(page, page, 1);
      const outer = side === 'left' ? '--bounty-fan-right' : '--bounty-fan-left';
      const inner = side === 'left' ? '--bounty-fan-left' : '--bounty-fan-right';
      // Both are measured from the felt-side edge of the 110px seat, so past
      // its 55px centre the fan starts on the outer half.
      expect(parseFloat(fan.style.getPropertyValue(outer)), side).toBeGreaterThan(55);
      expect(fan.style.getPropertyValue(inner), side).toBe('');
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

  it('proves geometrically across Widescreen 16:10 Landscape Oval (2..10-max) and Desktop Preferred Seat that villain cards stay outboard and clear of the felt', () => {
    const tableW = 960;
    const tableH = 600; // 16:10 widescreen oval
    const avatarSize = 84;
    const seatWidth = 120;
    const plateHeight = 50;
    const wrapOverlap = 6;
    const seatHeight = avatarSize + plateHeight - wrapOverlap;
    const feltLeft = (LANDSCAPE_FELT_WINDOW.left / 100) * tableW;
    const feltRight = ((LANDSCAPE_FELT_WINDOW.left + LANDSCAPE_FELT_WINDOW.width) / 100) * tableW;
    const feltTop = (LANDSCAPE_FELT_WINDOW.top / 100) * tableH;

    for (const [ringSize, positions] of Object.entries(LANDSCAPE_SEAT_LAYOUTS)) {
      for (let i = 1; i < positions.length; i++) {
        const pos = positions[i];
        const side = seatCardSide(pos.x, pos.y);
        const seatCenterX = (pos.x / 100) * tableW;
        const seatCenterY = (pos.y / 100) * tableH;
        const seatLeft = seatCenterX - seatWidth / 2;
        const seatTop = seatCenterY - seatHeight / 2;

        if (pos.x < 50) expect(side, `landscape ${ringSize}-max seat ${i + 1}`).toBe('left');
        else expect(side, `landscape ${ringSize}-max seat ${i + 1}`).toBe('right');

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
          const fanLeft = Math.min(...boxes.map((b) => b.left));
          const fanRight = Math.max(...boxes.map((b) => b.left + b.width));
          const fanBottom = Math.max(...boxes.map((b) => b.top + b.height));
          const fanCenterX = (fanLeft + fanRight) / 2;

          if (side === 'left') {
            expect(
              fanCenterX,
              `landscape ${ringSize}-max seat ${i + 1} (${cardCount}-card)`
            ).toBeLessThan(seatCenterX);
            if (pos.x <= 10) {
              expect(
                fanLeft,
                `landscape ${ringSize}-max left rail ${i + 1} must extend outboard of left rail`
              ).toBeLessThan(feltLeft);
            }
          } else {
            expect(
              fanCenterX,
              `landscape ${ringSize}-max seat ${i + 1} (${cardCount}-card)`
            ).toBeGreaterThan(seatCenterX);
            if (pos.x >= 90) {
              expect(
                fanRight,
                `landscape ${ringSize}-max right rail ${i + 1} must extend outboard of right rail`
              ).toBeGreaterThan(feltRight);
            }
          }
          if (pos.y <= 10) {
            expect(
              fanBottom,
              `landscape ${ringSize}-max top cap ${i + 1} must stay above landscape felt`
            ).toBeLessThan(feltTop + 26);
          }
        }
      }
    }

    // Desktop Preferred Seat: when Hero picks a side seat, an opponent occupies the
    // bottom-center slot (x=50, y=88..92). Its closed fan stays right of center and
    // clears the nameplate top edge cleanly.
    const bottomSide = seatCardSide(50, 88);
    expect(bottomSide).toBe('right');
    const bottomCenterX = 0.5 * 480;
    const bottomSeatTop = 0.88 * 793 - (76 + 46 - 6) / 2;
    const plateTop = bottomSeatTop + 76 - 6;
    for (const cardCount of [2, 4, 5, 6] as const) {
      const boxes = hiddenFanReservations({
        seatLeft: bottomCenterX - 57.5,
        seatTop: bottomSeatTop,
        seatWidth: 115,
        avatarSize: 76,
        wrapOverlap: 6,
        scale: 1,
        side: bottomSide,
        inward: false,
        count: cardCount,
      });
      const fanCenterX =
        (Math.min(...boxes.map((b) => b.left)) + Math.max(...boxes.map((b) => b.left + b.width))) /
        2;
      const fanBottom = Math.max(...boxes.map((b) => b.top + b.height));
      expect(fanCenterX).toBeGreaterThan(bottomCenterX);
      expect(fanBottom).toBeLessThanOrEqual(plateTop);
    }
  });

  it('enforces single-source-of-truth fan spec, replay parity, compact tile floor, high-contrast rim, and animation specificity fixes', () => {
    const seatTsx = read('src/components/table/SeatSlot.tsx');
    const mobileRes = read('src/components/table/mobileAvatarReservations.ts');
    const seatCss = read('src/components/table/SeatSlot.css');
    const replayCss = read('src/components/replay/SharedTableStage.css');
    const cardImageCss = read('src/components/table/CardImage.css');
    const tablePageTsx = read('src/pages/TablePage.tsx');

    // Single source of truth for fan constants
    expect(VILLAIN_CARD_AVATAR_RATIO).toBeCloseTo(0.346, 3);
    expect(VILLAIN_CARD_MIN_HEIGHT_PX).toBe(17);
    expect(VILLAIN_CARD_COMPACT_TILE_MIN_HEIGHT_PX).toBe(13);
    expect(seatTsx).toContain("from './villainFanSpec'");
    expect(mobileRes).toContain("from './villainFanSpec'");
    expect(mobileRes).not.toMatch(/const FANS\s*:/);

    // Hand replay stage re-declares --vh-overlap and --vh-fan-w for 4/5/6-card Omaha parity
    expect(replayCss).toContain('--vh-overlap:');
    expect(replayCss).toContain('--vh-fan-w:');

    // Compact multi-table tile rule uses the 13px floor (not bloated >= 17px on tiny 36px tiles)
    const compactTileRule = ALL_RULES.find(
      (r) =>
        r.file === 'src/components/table/SeatSlot.css' &&
        r.selector.includes('.multi-table-grid__cell') &&
        r.selector.includes('.seat__cards--opponent:not(.seat__cards--revealed)')
    );
    expect(compactTileRule, 'compact multi-table tile floor rule must exist').toBeTruthy();
    expect(extractDecl(compactTileRule!.body, '--vh-card-h')[0]).toContain(
      `max(${VILLAIN_CARD_COMPACT_TILE_MIN_HEIGHT_PX}px`
    );

    // High-contrast mode preserves 1px rim on compact tiled villain backs
    expect(cardImageCss).toMatch(
      /\[data-desktop-stage-compact='1'\]\[data-desktop-high-contrast='1'\][\s\S]*?\.seat__cards--opponent:not\(\.seat__cards--revealed\)[\s\S]*?border-width:\s*1px\s*!important/
    );

    // Crazy Pineapple opponent discard specificity fix (0-3-0 beats 0-2-0 .seat__cards--opponent .seat__card--back)
    expect(seatCss).toContain('.seat__cards--opponent .seat__card--back.seat__card--discarding');

    // PLO4/5/6 opponent deal stagger fix (2-card hero :nth-child(2) delay scoped away from opponents)
    expect(seatCss).toContain(
      '.seat__cards--dealing:not(.seat__cards--opponent) > .seat__card:nth-child(2)'
    );

    // Every full-res table card back (12 canonical/legacy + 4 flat 2:3 reward decks)
    // has a matching versioned compact-v2 high-DPI 2:3 lossless VP8L variant (>= 160x240)
    // so returning players bust 30-day HTTP/SW caches immediately and see zero moire.
    const backsDir = resolve(ROOT, 'public/cards/backs/table');
    const compactDir = resolve(ROOT, 'public/cards/backs/table', CARD_BACK_COMPACT_VERSION);
    const fullBacks = readdirSync(backsDir).filter((f) => f.endsWith('.webp'));
    expect(fullBacks.length).toBeGreaterThanOrEqual(16);
    for (const file of fullBacks) {
      const compactPath = resolve(compactDir, file);
      expect(
        existsSync(compactPath),
        `compact villain card-back asset missing for public/cards/backs/table/${CARD_BACK_COMPACT_VERSION}/${file}`
      ).toBe(true);
      const buf = readFileSync(compactPath);
      expect(buf.subarray(0, 4).toString('ascii'), `${file} RIFF header`).toBe('RIFF');
      expect(buf.subarray(8, 12).toString('ascii'), `${file} WEBP header`).toBe('WEBP');
      const chunkType = buf.subarray(12, 16).toString('ascii');
      expect(chunkType, `${CARD_BACK_COMPACT_VERSION}/${file} must be lossless VP8L`).toBe('VP8L');
      const b0 = buf[21];
      const b1 = buf[22];
      const b2 = buf[23];
      const b3 = buf[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      expect(
        width,
        `${CARD_BACK_COMPACT_VERSION}/${file} width must be >= 160px for Retina crispness`
      ).toBeGreaterThanOrEqual(160);
      expect(
        height,
        `${CARD_BACK_COMPACT_VERSION}/${file} height must be >= 240px for Retina crispness`
      ).toBeGreaterThanOrEqual(240);
      expect(
        width / height,
        `${CARD_BACK_COMPACT_VERSION}/${file} must keep exact 2:3 aspect ratio`
      ).toBeCloseTo(2 / 3, 3);
    }

    // Crisp single-rim villain card-back rendering contract (no double white outer
    // shadow, no background-size: contain letterboxing, no blue wrapper corner bleed,
    // and no parent filter: drop-shadow bitmap blur on rotated villain card fans).
    const hotfixCss = read('src/components/table/TableVisualHotfix.css');
    expect(hotfixCss).toMatch(
      /\.seat__cards--opponent:not\(\.seat__cards--revealed\)[\s\S]*?\.card-image--back[\s\S]*?\.card-back[\s\S]*?background-size:\s*cover,\s*cover\s*!important/
    );
    expect(hotfixCss).toMatch(
      /\.table-page:not\(\[data-desktop-high-contrast='1'\]\)[\s\S]*?\.seat__cards--opponent:not\(\.seat__cards--revealed\)[\s\S]*?border:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.95\)\s*!important/
    );
    expect(hotfixCss).toMatch(
      /\.table-page\s+\.seat__cards--opponent\s+\.seat__card--back\s*\{[^}]*background-color:\s*transparent\s*!important/
    );
    const doubleWhiteHaloViolations = ALL_RULES.filter(
      (r) =>
        isOpponentCardsSelector(r.selector) &&
        !isRevealedSelector(r.selector) &&
        isCardChildSelector(r.selector) &&
        !r.selector.includes('.card-back') &&
        /0\s+0\s+0\s+\d+(?:\.\d+)?px\s+rgba\(\s*255,\s*255,\s*255/.test(r.body)
    );
    expect(
      doubleWhiteHaloViolations.map((r) => `${r.file} [${r.context}] ${r.selector}`),
      'Opponent .seat__card must not stack a second white outer box-shadow ring over .card-back white border'
    ).toEqual([]);
    const parentBlurFilterViolations = ALL_RULES.filter(
      (r) =>
        isOpponentCardsSelector(r.selector) &&
        !isRevealedSelector(r.selector) &&
        !isCardChildSelector(r.selector) &&
        extractDecl(r.body, 'filter').some((v) => v.includes('drop-shadow('))
    );
    expect(
      parentBlurFilterViolations.map((r) => `${r.file} [${r.context}] ${r.selector}`),
      'Opponent card fan wrapper must not apply filter: drop-shadow(...) which raster-blurs rotated mini backs'
    ).toEqual([]);

    // Active/winner opponent card glows use --vh-card-shadow and must not be
    // clobbered by higher-specificity plain box-shadow overrides on desktop.
    const clobberingDesktopShadows = ALL_RULES.filter(
      (r) =>
        isOpponentCardsSelector(r.selector) &&
        !isRevealedSelector(r.selector) &&
        isCardChildSelector(r.selector) &&
        !r.selector.includes('.card-back') &&
        !r.selector.includes('.seat--active') &&
        !r.selector.includes('.seat--winner') &&
        !r.selector.includes('data-desktop-high-contrast') &&
        extractDecl(r.body, 'box-shadow').some((v) => !v.includes('--vh-card-shadow'))
    );
    expect(
      clobberingDesktopShadows.map((r) => `${r.file} [${r.context}] ${r.selector}`),
      'Desktop rules must not override --vh-card-shadow on opponent .seat__card'
    ).toEqual([]);

    // Deep-audit hardening locks (2026-12-13):
    const hudSeatBoxTsx = read('src/components/hud/HudSeatBox.tsx');
    expect(hudSeatBoxTsx).not.toMatch(
      /\[\s*innerFirst\s*\?\s*rightX\s*:\s*leftX\s*,\s*besideTop\s*\]/
    );
    expect(seatTsx).toContain("player.status === 'disconnected'");
    expect(seatTsx).toContain(
      'const fanCount = Math.min(6, opponentCardCount + (discardFlight ? 1 : 0))'
    );
    expect(seatTsx).toContain('!!player.showCards && (player.holeCards?.length ?? 0) > 0');
    expect(seatCss).toMatch(/\.seat__cards--showdown\s+\.seat__card\s*\{[^}]*perspective:\s*600px/);
    expect(seatCss).toContain('.seat__cards--showdown .seat__card:nth-child(6)');
    expect(seatCss).toContain('.seat__cards--folding > .seat__card:nth-child(6)');
    expect(seatCss).toContain(
      '.seat-wrapper--cap .seat .seat__cards--opponent.seat__cards--revealed'
    );
    expect(read('src/hooks/useProtectedCardLayout.ts')).toContain(
      "row.closest('.seat-wrapper--top, .seat-wrapper--cap')"
    );
    expect(seatCss).toContain(
      "[data-seats='7'], [data-seats='8'], [data-seats='9'], [data-seats='10']"
    );
    expect(replayCss).toContain(".table-page.shared-table-stage[data-seats='10']");
    expect(replayCss).toMatch(/--vh-corner-drop:[\s\S]*?top:\s*calc\([\s\S]*?--vh-corner-drop/);
    const tableCss = read('src/pages/TablePage.css');
    expect(tableCss).toContain(
      '.table-page.table-page--desktop-ui:not(.table-page--desktop-landscape)'
    );
    expect(tableCss).toContain('.seat-wrapper:not(.seat-wrapper--hero-custom-slot)');
    const replayTsx = read('src/components/replay/SharedTableStage.tsx');
    expect(replayTsx).toContain('data-cards-theme={normalizeCardBack(appearance?.cardBack)}');
    expect(replayTsx).toContain('discardedSeatsByFrame');
    expect(tablePageTsx).toContain('cardBackCompactImageUrl(activeCardBack)');
    expect(tablePageTsx).toContain('shouldShowCashSoloWaitingNotice({');
    expect(tableCss).toContain(
      '.table-surface:has(.table-conn-banner, .disconnect-toast, .lightning-felt-notices)'
    );

    // Quiet solo-cash waiting indicator wired on the felt with pointer-events: none
    expect(tablePageTsx).toContain('data-testid="cash-solo-waiting-notice"');
    expect(tablePageTsx).toContain('Waiting For Players');
    // It also says the seat is taken and dealing starts by itself (2026-12-25).
    expect(tablePageTsx).toContain('{CASH_SOLO_WAITING_DETAIL}');
    expect(CASH_SOLO_WAITING_DETAIL).toBe(
      'You Are Seated. Dealing Starts As Soon As Another Player Joins.'
    );
    const waitingRule = ALL_RULES.find(
      (r) => r.file === 'src/pages/TablePage.css' && r.selector === '.cash-solo-waiting-notice'
    );
    expect(waitingRule, '.cash-solo-waiting-notice CSS rule must exist').toBeTruthy();
    expect(extractDecl(waitingRule!.body, 'pointer-events')[0]).toBe('none');

    // Pure solo cash waiting notice predicate covers readiness, Lightning,
    // DisconnectToast, multi-table isActive, and post-hand hold edge cases.
    const baseWaiting = {
      isActive: true,
      seatFirstBuyIn: false,
      isTournament: false,
      hasLightningRoom: false,
      lightningStartingHere: false,
      anchorLightningClusterId: null,
      lightningHandoffJoining: false,
      lightningHandoffReady: false,
      dealingHaltedReason: null,
      heroSeat: 1,
      heroIsSittingOut: false,
      heroDisplayStack: 200,
      heroSeatArrival: 'seated',
      isHandInProgress: false,
      winnerBandActive: false,
      communityCardCount: 0,
      players: [{ status: 'active', stack: 200, seatArrival: 'seated' }],
      engineWsStatus: 'connected',
      disconnectToastVisible: false,
    };
    expect(shouldShowCashSoloWaitingNotice(baseWaiting)).toBe(true);
    expect(
      countReadyCashPlayers([
        { status: 'active', stack: 200, seatArrival: 'seated' },
        { status: 'sitting_out', stack: 200, seatArrival: 'seated' },
        { status: 'away', stack: 200, seatArrival: 'seated' },
        { status: 'active', stack: 0, seatArrival: 'seated' },
        { status: 'active', stack: 200, seatArrival: 'buying_in' },
      ])
    ).toBe(1);
    expect(
      shouldShowCashSoloWaitingNotice({
        ...baseWaiting,
        players: [
          { status: 'active', stack: 200, seatArrival: 'seated' },
          { status: 'sitting_out', stack: 200, seatArrival: 'seated' },
        ],
      })
    ).toBe(true);
    expect(
      shouldShowCashSoloWaitingNotice({
        ...baseWaiting,
        players: [
          { status: 'active', stack: 200, seatArrival: 'seated' },
          { status: 'active', stack: 150, seatArrival: 'seated' },
        ],
      })
    ).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, isActive: false })).toBe(false);
    expect(
      shouldShowCashSoloWaitingNotice({ ...baseWaiting, anchorLightningClusterId: 'cluster-1' })
    ).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, lightningHandoffJoining: true })).toBe(
      false
    );
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, lightningHandoffReady: true })).toBe(
      false
    );
    expect(
      shouldShowCashSoloWaitingNotice({ ...baseWaiting, dealingHaltedReason: 'lightning' })
    ).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, disconnectToastVisible: true })).toBe(
      false
    );
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, winnerBandActive: true })).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, communityCardCount: 5 })).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, heroDisplayStack: 0 })).toBe(false);
    expect(shouldShowCashSoloWaitingNotice({ ...baseWaiting, heroSeatArrival: 'buying_in' })).toBe(
      false
    );
  });
});
