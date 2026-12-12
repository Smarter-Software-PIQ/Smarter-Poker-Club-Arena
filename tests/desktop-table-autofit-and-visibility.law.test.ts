/**
 * LAW: Desktop tables auto-fit constrained viewports cleanly, keep opponent
 * face-down cards unobstructed and readable, keep bounties below revealed
 * hands, keep the ALL IN banner on one line, and keep modals unscaled.
 *
 * Regression guard for the 2026-12-11 Windows desktop report ("the rake"):
 * on 1366x768 laptops and 1080p @ 125%–150% Windows scale, ~345px of fixed
 * vertical chrome crushed `.table-scaler` to 200–225px wide while desktop seat
 * pods stayed at fixed floors, causing seats to collide onto the board and
 * burying tiny 11.5x17px opponent card backs behind avatars and bounty pills.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computeDesktopTableFit, DESKTOP_TABLE_SIZE_PRESETS } from '../src/lib/desktopTableFit';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const TABLE_CSS = strip(read('src/pages/TablePage.css'));
const SEAT_CSS = strip(read('src/components/table/SeatSlot.css'));
const TABLE_TSX = read('src/pages/TablePage.tsx');
const PROTECTED_LAYOUT = read('src/hooks/useProtectedCardLayout.ts');
const PROTECTED_PLACEMENT = read('src/lib/protectedCardPlacement.ts');

describe('desktop canonical auto-fit stage and breakpoints', () => {
  it('closes the 769px–1023px desktop landscape max-width dead-zone', () => {
    expect(TABLE_CSS).toMatch(
      /@media \(min-width: 769px\) and \(min-height: 501px\)\s*\{[\s\S]*?\.table-scaler\s*\{[\s\S]*?max-width:\s*600px;/
    );
  });

  it('reclaims unused BBJ top reserve on desktop tournaments', () => {
    expect(TABLE_CSS).toMatch(
      /@media \(min-width: 769px\) and \(min-height: 501px\)\s*\{[\s\S]*?\.table-page--tournament \.table-container\s*\{[\s\S]*?--sp-table-top:\s*calc\(48px \+ var\(--sp-page-inset-top\)\);/
    );
  });

  it('declares pure-CSS canonical stage heights matching every desktop preset', () => {
    expect(TABLE_CSS).toMatch(/\.table-page__stage\s*\{\s*display:\s*contents;\s*\}/);
    expect(TABLE_CSS).toMatch(
      /\.table-page--desktop-stage \.table-container,\s*\.table-page--desktop-stage\.table-page--embedded \.table-container\s*\{\s*--sp-page-h:\s*1000px;\s*\}/
    );
    expect(TABLE_CSS).toContain(
      `--sp-page-h: ${DESKTOP_TABLE_SIZE_PRESETS.compact.canonicalHeightPx}px;`
    );
    expect(TABLE_CSS).toContain(
      `--sp-page-h: ${DESKTOP_TABLE_SIZE_PRESETS.large.canonicalHeightPx}px;`
    );
    expect(TABLE_CSS).toContain(
      `--sp-page-h: ${DESKTOP_TABLE_SIZE_PRESETS.max.canonicalHeightPx}px;`
    );
  });

  it('keeps TableModalsLayer outside .table-page__stage so modals stay unscaled and readable', () => {
    const stageOpen = TABLE_TSX.indexOf("? 'table-page__stage table-page__stage--active'");
    const modalsAt = TABLE_TSX.indexOf('<TableModalsLayer');
    const hintAt = TABLE_TSX.indexOf('className="desktop-fit-hint"');
    expect(stageOpen).toBeGreaterThan(-1);
    expect(hintAt).toBeGreaterThan(stageOpen);
    expect(modalsAt).toBeGreaterThan(hintAt);
  });

  it('guarantees canonical 9-max tournament clearance across constrained desktop viewports', () => {
    // At 1000px canonical desktop tournament stage:
    // top(48) + action(70+10+1+8+80=169) + heroClear(78) = 295px -> feltH = 705px, feltW = 426px.
    // 9-max vertical gaps: 6%->25% = 134px, 25%->58% = 233px, 58%->82.5% = 173px (> 118px pod).
    for (const vp of [
      { vw: 1280, vh: 570, sw: 1280, sh: 521 },
      { vw: 1366, vh: 618, sw: 1366, sh: 569 },
      { vw: 1536, vh: 714, sw: 1536, sh: 665 },
      { vw: 900, vh: 700, sw: 900, sh: 651 },
    ]) {
      const fit = computeDesktopTableFit({
        viewportWidth: vp.vw,
        viewportHeight: vp.vh,
        slotWidth: vp.sw,
        slotHeight: vp.sh,
        mode: 'auto',
      });
      const canonicalTableH = fit.canonicalHeightPx - 48 - 169 - 78;
      const canonicalTableW = canonicalTableH * 0.605;
      const tightestNineMaxGap = canonicalTableH * 0.19;
      expect(canonicalTableW).toBeGreaterThanOrEqual(400);
      expect(tightestNineMaxGap).toBeGreaterThan(125);
    }
  });
});

describe('desktop opponent card-back visibility, bounty layering, and ALL IN banner', () => {
  it('places desktop opponent closed fans inboard clear of avatars and Post-It markers with a readable >=26px floor', () => {
    expect(SEAT_CSS).toMatch(
      /@media \(min-width: 769px\) and \(min-height: 501px\)\s*\{[\s\S]*?\.table-page \.seat__cards--opponent:not\(\.seat__cards--revealed\)\s*\{[\s\S]*?--vh-card-h:\s*max\(26px,\s*calc\(var\(--seat-avatar-size,\s*84px\) \* 0\.42\)\);/
    );
    expect(SEAT_CSS).toMatch(
      /\.table-page \.seat--cards-left \.seat__cards--opponent:not\(\.seat__cards--revealed\)\s*\{[\s\S]*?left:\s*calc\(50% \+ var\(--seat-avatar-size,\s*84px\) \/ 2 \+ 10px\);/
    );
    expect(SEAT_CSS).toMatch(
      /\.table-page \.seat--cards-right \.seat__cards--opponent:not\(\.seat__cards--revealed\)\s*\{[\s\S]*?right:\s*calc\(50% \+ var\(--seat-avatar-size,\s*84px\) \/ 2 \+ 10px\);/
    );
    expect(PROTECTED_LAYOUT).toContain(
      'const desktopInwardFans = window.innerWidth >= 769 && window.innerHeight > 500;'
    );
    expect(PROTECTED_PLACEMENT).toContain('.seat__bounty');
  });

  it('keeps bounty pills strictly below revealed showdown cards (z-index < 14)', () => {
    expect(SEAT_CSS).toMatch(
      /\.table-page \.seat:has\(> \.seat__cards--revealed\) > \.seat__bounty\s*\{\s*z-index:\s*12;\s*\}/
    );
  });

  it('keeps the ALL IN splash banner on one line sized from --table-w', () => {
    const start = TABLE_CSS.indexOf('.allin-banner__text {');
    expect(start).toBeGreaterThan(-1);
    const block = TABLE_CSS.slice(start, TABLE_CSS.indexOf('}', start));
    expect(block).toContain('white-space: nowrap;');
    expect(block).toContain('var(--table-w');
    expect(block).not.toContain('9vw');
  });
});
