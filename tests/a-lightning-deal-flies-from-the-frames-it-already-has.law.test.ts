/**
 * LAW: A LIGHTNING DEAL FLIES FROM THE FRAMES IT ALREADY HAS.
 *
 * CLAUDE.md 10.6: animations must always play. A Lightning engine that waits
 * for the new table's opponents sends an arrival window (`lightning_arrival_ms`
 * on hand_started), and TablePage starts that hand's deal on a timer after it.
 * By then the hand's snapshot and private cards have already landed, and a
 * quiet table sends nothing more until somebody acts.
 *
 * WHAT BROKE (2026-12-16 to 2026-12-17). #13456 moved the Lightning roster gate
 * into a `useMemo` keyed on the snapshot and the roster. The gate also reads
 * `dealPresentationHandRef.current`, which the timer writes, and writing a ref
 * re-runs no memo. The memo therefore kept the empty seat list it computed while
 * the ref still named the previous hand, DealAnimation waited for a roster the
 * page already had, and gave up after SEAT_WAIT_MS: no cards flew unless a later
 * snapshot happened to arrive inside that wait. Production Post-Deploy E2E run
 * 49950091614 waited fifteen seconds for thirty flying cards and saw none.
 *
 * The behaviour is proved in a real browser by the case "a deal that waits for
 * the arrival window flies with nothing sent after its snapshot" in
 * tests/live-turn/lightning-hero-cards.pw.ts. This file pins the cause so the
 * regression is refused before a browser is needed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  lightningDealAwaitsItsRoster,
  NO_DEAL_SEATS,
} from '../src/lightning/lightningTransitionMotion';

const page = readFileSync(resolve(process.cwd(), 'src/pages/TablePage.tsx'), 'utf8');
const liveTurn = readFileSync(
  resolve(process.cwd(), 'tests/live-turn/lightning-hero-cards.pw.ts'),
  'utf8'
);

const ready = {
  lightningRoom: true,
  presentedHand: 11,
  snapshotHand: 11,
  snapshotApplied: true,
  tableHand: 11,
};

describe('a Lightning deal flies from the frames it already has', () => {
  it('reads the roster as soon as the presented hand is the applied snapshot hand', () => {
    expect(lightningDealAwaitsItsRoster(ready)).toBe(false);
  });

  it('the answer changes when ONLY the presented hand changes, which is what the timer does', () => {
    // Snapshot and roster for hand 11 are already on the page; the ref still names hand 10.
    const beforeTimer = { ...ready, presentedHand: 10 };
    expect(lightningDealAwaitsItsRoster(beforeTimer)).toBe(true);
    // The arrival-window timer fires: nothing but the presented hand moves.
    expect(lightningDealAwaitsItsRoster({ ...beforeTimer, presentedHand: 11 })).toBe(false);
  });

  it('still holds the roster back while the previous table is on screen', () => {
    expect(lightningDealAwaitsItsRoster({ ...ready, snapshotHand: 10 })).toBe(true);
    expect(lightningDealAwaitsItsRoster({ ...ready, snapshotApplied: false })).toBe(true);
    expect(lightningDealAwaitsItsRoster({ ...ready, tableHand: 10 })).toBe(true);
    expect(lightningDealAwaitsItsRoster({ ...ready, snapshotHand: Number.NaN })).toBe(true);
  });

  it('an ordinary table is never held back', () => {
    expect(
      lightningDealAwaitsItsRoster({
        lightningRoom: false,
        presentedHand: 0,
        snapshotHand: 7,
        snapshotApplied: false,
        tableHand: 7,
      })
    ).toBe(false);
  });

  it('the not-ready value is one stable empty list', () => {
    expect(NO_DEAL_SEATS).toEqual([]);
  });

  it('TablePage evaluates the gate on every render, from the ref, and never inside a memo', () => {
    expect(page).toMatch(
      /const dealActiveSeats = lightningDealAwaitsItsRoster\(\{[\s\S]{0,400}?presentedHand: dealPresentationHandRef\.current,[\s\S]{0,400}?\}\)\s*\? NO_DEAL_SEATS\s*: dealSeatIndexes;/
    );
    expect(page).not.toMatch(/const dealActiveSeats = use(Memo|Callback|State|Ref)\b/);
    expect(page).toMatch(/activeSeats=\{dealActiveSeats\}/);
  });

  it('the memoized seat list depends on the roster alone', () => {
    const memo = /const dealSeatIndexes = useMemo\(([\s\S]{0,600}?)\n {2}\);/.exec(page);
    expect(memo, 'dealSeatIndexes is a useMemo').not.toBeNull();
    expect(memo![1]).not.toContain('.current');
    expect(memo![1]).toMatch(/\[tableState\.players\]\s*$/);
  });

  it('the browser case that sends an arrival window and then nothing stays in the live-turn suite', () => {
    expect(liveTurn).toContain(
      "test('a deal that waits for the arrival window flies with nothing sent after its snapshot'"
    );
    expect(liveTurn).toMatch(/engine\.handStarted\(102, 420\);/);
    expect(liveTurn).toMatch(
      /locator\('\.deal-animation__card'\)\)\.toHaveCount\(30, \{ timeout: 5_000 \}\)/
    );
  });
});
