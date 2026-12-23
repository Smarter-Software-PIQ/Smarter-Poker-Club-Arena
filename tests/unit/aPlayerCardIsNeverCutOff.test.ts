/**
 * Dan, 2026-11-27: "INSURE THINGS AREN'T CUT OFF ON THE BOTTOM." The rendered
 * proof is tests/e2e/css/club-members-containment.spec.ts, which draws every
 * card at the pitch rosterCardPitchFor returns and fails if any line leaves
 * the card. This pins the wiring that proof depends on.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ROSTER_CARD_PITCH_DEFAULT,
  ROSTER_CARD_PITCH_TIERS,
  rosterCardPitchFor,
} from '../../src/lib/rosterCardPitch';

import { rosterOffsets, rosterStart } from '../../src/hooks/useRosterWindow';

const root = resolve(__dirname, '../..');
const PAGE = readFileSync(resolve(root, 'src/pages/ClubMembersPage.tsx'), 'utf8');
const SPEC = readFileSync(resolve(root, 'tests/e2e/css/club-members-containment.spec.ts'), 'utf8');
const CSS = readFileSync(resolve(root, 'src/components/lobby/ArenaWorkspace.css'), 'utf8');

describe('a player card is never cut off', () => {
  it('sizes every card from the viewport pitch the containment spec renders', () => {
    expect(PAGE).toMatch(/const rowHeight = useRosterCardPitch\(\);/);
    expect(PAGE).toMatch(/'--member-row-pitch': `\$\{rowHeight\}px`/);
    expect(SPEC).toContain('--member-row-pitch:${rosterCardPitchFor(width)}px');
    // The spec checks the seated table line and the online status too: the
    // table name is the line that ran off the bottom of the card.
    expect(SPEC).toMatch(/\.member-online, \.member-seated,/);
  });

  it('uses the directory pitch for scrolling and the card, including the narrowest phones', () => {
    expect(PAGE).toContain("rosterCardPitchFor(window.innerWidth, 'directory')");
    expect(PAGE).toContain('itemHeight: rowHeight');
    const widths = [320, 360, 361, 375, 393, 480, 481, 768, 1440];
    const heights = widths.map((width) => rosterCardPitchFor(width, 'directory'));
    expect(heights).toEqual([...heights].sort((a, b) => b - a));
    expect(heights[0]).toBeGreaterThan(heights[4]);
    expect(heights[4]).toBeGreaterThan(heights.at(-1)!);
  });

  it('reserves additional room only for a measured player, including after Live Now re-orders', () => {
    const alice = { user_id: 'alice' };
    const bob = { user_id: 'bob' };
    const eve = { user_id: 'eve' };
    const tall = new Map([['bob', 237]]);
    const offsets = rosterOffsets([alice, bob, eve], tall, 138);
    expect(offsets).toEqual([0, 138, 375, 513]);
    expect(rosterStart(offsets, 0, 5)).toBe(0);
    expect(rosterStart(offsets, 374, 0)).toBe(1);
    expect(rosterStart(offsets, 375, 0)).toBe(2);
    expect(rosterStart(offsets, 375, 1)).toBe(1);
    expect(rosterOffsets([bob, eve, alice], tall, 138)).toEqual([0, 237, 375, 513]);
    expect(rosterOffsets([eve, alice], tall, 138)).toEqual([0, 138, 276]);
  });

  it('gives the status line the full card width', () => {
    expect(CSS).toMatch(/\.club-members-page \.member-subline \{\s*grid-area: 2 \/ 1 \/ 3 \/ 3;/);
  });

  it('only ever grows the card on a narrower screen', () => {
    const widths = [320, 340, 341, 360, 361, 400, 401, 480, 481, 768, 1440];
    for (let i = 1; i < widths.length; i += 1) {
      const narrower = rosterCardPitchFor(widths[i - 1]);
      const wider = rosterCardPitchFor(widths[i]);
      if (widths[i] > 480) continue;
      expect(narrower).toBeGreaterThanOrEqual(wider);
    }
    expect(rosterCardPitchFor(Number.NaN)).toBe(ROSTER_CARD_PITCH_DEFAULT);
    expect(ROSTER_CARD_PITCH_TIERS.map((t) => t.maxWidth)).toEqual(
      [...ROSTER_CARD_PITCH_TIERS.map((t) => t.maxWidth)].sort((a, b) => a - b)
    );
  });
});
