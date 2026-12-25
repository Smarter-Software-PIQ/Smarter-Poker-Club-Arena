/**
 * LAW (PLO lead-26 worker replay35, 2026-12-25): THE REPLAY'S MEMORY HOLDS THE HORSE-ONLY HANDS A LIVE HORSE LEARNED FROM.
 *
 * WHAT BROKE. A live Horse's observer view learns every hand it is dealt, a person in it or not. The guard's pull
 * gave the replay the hands WITH a person only (`h.has_human`): Dec 18-25 PLO4 cash had 83,543 Horse-only hands and
 * 1,618 with a person. The replayed memory held 2 hands (median) of a Horse opponent where the live record (`or`)
 * says 14, and equalled the live count on 30% of PLO4 Horse opponents; with the Horse-only hands, on 74%, and the
 * PLO4 cash self-check excess went from +2.5% to +1.8% +/- 0.3 (n 5,338)
 * (docs/horse-root-causes.d/the-replay-memory-never-saw-a-horse-only-hand.md).
 *
 *   A  the replay's memory learns a Horse-only hand when it is given one, read through the pull's own row reader: the
 *      deciding Horse's count of each Horse opponent rises by one per hand, as the live record's does;
 *   B  the pull gives them: one query text serves the people hands and the Horse-only hands; the Horse-only parts are
 *      of the job's games and formats, start a boot's 72 hours (4 days) before the window, carry names the replay's
 *      reader accepts, are cached apart, and the pull writes what it held (history-meta.json); the valuation prints it,
 *      and says so when a pull does not;
 *   C  leaving them out is possible only by name (--horse-only-days 0), never by a short number;
 *   D  the guard asks the replay to rebuild the platform's shared row of every seated player (--platform-rows: a live
 *      worker holds it; the flag existed since Dec 24 and the guard never passed it), the replay output says whether it
 *      did (meta.platformRows), and the valuation prints it. With the rows and the Horse-only hands the PLO4 cash
 *      excess is +0.9% +/- 0.2 (n 5,338).
 * The old pull fails B, C and D.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FIXTURE from '../engine/horseComplaints/plo5-set-raises-a-pot-turn-lead-on-the-straight-card.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { HorseMind } from '../engine/HorseMind.js';
import { AsOfOpponentMemory, historyHandOf } from './ReplayOpponentMemory.js';
import { AsOfBetRead, replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const FX = FIXTURE as unknown as {
  variant: string;
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const T = Date.parse('2026-12-01T12:00:00Z');
const ids = ['', 'h1', 'h2', 'h3', 'h4', 'h5', 'person-6'];
const extracted: ExtractedHand = {
  handId: '00000000-0000-4000-8000-000000000936',
  variant: FX.variant,
  bigBlind: 2,
  smallBlind: 1,
  players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: ids[seat]!, isHorse: seat !== 6 })),
  horseHoleCards: { h4: FX.hole['4']! },
  actions: FX.actions.map(
    (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
  ),
};
/** the Horse's flop decision: two Horses (seats 1 and 3) and the person (seat 6) are still in */
const NODE = { seat: 4, street: 'flop', ord: 15 };

/** A hand with no person in it, as the pull's own query returns a row (hand_history columns under their short names). */
function horseOnlyRow(n: number, variant: string): Record<string, unknown> {
  const at = T - 3_600_000 + n * 60_000;
  const act = (seat: number, action: string, amount: number, k: number) => ({
    dead: false,
    seat,
    stage: 'preflop',
    action,
    amount,
    origin: action === 'sb' || action === 'bb' ? 'forced' : 'horse_policy',
    userId: seat === 6 ? 'h6' : ids[seat],
    timestamp: at + k,
  });
  return {
    id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    created_at: new Date(at + 100).toISOString(),
    gv: variant,
    tid: '20000000-0000-4000-8000-000000000001',
    hn: 62_000_000 + n,
    tourney: false,
    pmd: null,
    bb: 2,
    cc: [],
    sd: null,
    // six dealt, as the job hand: a table-size class is its own record. Seat 6 is a sixth Horse, not the person.
    np: 6,
    pl: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: seat === 6 ? 'h6' : ids[seat] })),
    act: [
      act(1, 'sb', 1, 0),
      act(2, 'bb', 2, 1),
      act(3, 'raise', 7, 2),
      act(4, 'fold', 0, 3),
      act(5, 'call', 7, 4),
      act(6, 'fold', 0, 5),
      act(1, 'fold', 0, 5),
      act(2, 'fold', 0, 6),
      act(3, 'check', 0, 7),
    ],
  };
}

function countsHeld(rows: Array<Record<string, unknown>>): Map<number, number> {
  const hands = rows.map((r) => historyHandOf(r));
  expect(hands.every((h) => h !== null)).toBe(true);
  const lines: ReplayLine[] = [];
  replayJob({ hands: [{ hand: extracted, nodes: [{ ...NODE, record: { a: 'call' } }] }] }, [], {
    seeds: [1],
    memory: {
      history: new AsOfOpponentMemory(hands as never),
      betRead: new AsOfBetRead([]),
      hud: null,
    },
    onLine: (l) => lines.push(l),
  });
  expect(lines[0]!.error).toBeUndefined();
  return new Map(lines[0]!.inputs!.or);
}

describe("LAW: the replay's memory holds the Horse-only hands a live Horse learned from", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    HorseMind.reset();
  });

  it('A: a Horse-only hand given to the history is learned; the count of a Horse opponent rises with each', () => {
    const none = countsHeld([]);
    const three = countsHeld([1, 2, 3].map((n) => horseOnlyRow(n, FX.variant)));
    const horses = [...none.keys()].filter((seat) => seat !== 6 && seat !== NODE.seat);
    expect(horses.sort()).toEqual([1, 3]);
    for (const seat of horses) {
      expect(none.get(seat)).toBe(0);
      expect(three.get(seat)).toBe(3);
    }
    // the person was in none of those hands: the replay knows of him exactly what it did
    if (none.has(6)) expect(three.get(6)).toBe(none.get(6));
  });

  it('B: the pull gives them, for the games and formats of the job, from 4 days before the window, and says so', () => {
    const sh = read('scripts/ops/horse-option-guard-replay.sh');
    // one query text for both kinds of hand
    expect(sh.split('from hand_history h where $1').length - 1).toBe(1);
    expect(sh).toContain(
      `hist_day "h.has_human and h.game_variant in ('nlh','plo4','plo5','plo6')" "$day"`
    );
    expect(sh).toContain('hist_day "not h.has_human and $TSQL and h.game_variant in ($GV)" "$day"');
    // from 4 days before --since by default (a boot rebuilds the record from the 72 h before it)
    expect(sh).toMatch(/HDAYS=18; HODAYS=4;/);
    expect(sh).toContain('for day in $(days "$SINCE" "$HODAYS"); do');
    // their parts carry names the replay's reader accepts, numbered apart from the people parts
    expect(sh).toMatch(/HO=0; j=50000;/);
    expect(sh).toContain("f=$(printf 'part%05d.jsonl.gz' $j)");
    expect(read('server/scripts/horse-memory-replay.ts')).toContain(
      '.filter((n) => /^part\\d+\\.jsonl\\.gz$/.test(n))'
    );
    expect('part50003.jsonl.gz').toMatch(/^part\d+\.jsonl\.gz$/);
    // cached apart, by games and formats: a people-hands day is never read back as a Horse-only day or the reverse
    expect(sh).toContain('c=$CACHE/hist-horse-only-whole/$HOTAG/h-$day.jsonl.gz');
    // the pull writes what it held and the valuation prints it
    expect(sh).toContain('> $R/history-meta.json');
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toContain("lines.append('  HISTORY ' + history_says(HM))");
    expect(py).toContain('a pull from before 2026-12-25');
  });

  it("D: the guard asks the replay for the platform's shared rows, and the output says whether they were rebuilt", () => {
    // a live worker holds the pooled public row of every seated player; the flag existed and the guard never passed it
    for (const f of [
      'scripts/ops/horse-option-guard-replay.sh',
      'scripts/ops/horse-live-options-replay.sh',
    ])
      expect(read(f), f).toContain(
        '--runtime-settings $R/runtime-settings.json --platform-rows \\\n'
      );
    const meta = (platformRows: boolean) =>
      replayJob({ hands: [{ hand: extracted, nodes: [{ ...NODE, record: { a: 'call' } }] }] }, [], {
        seeds: [1],
        memory: {
          history: new AsOfOpponentMemory([], { platformRows }),
          betRead: new AsOfBetRead([]),
          hud: null,
        },
        onLine: () => undefined,
      }).meta;
    expect(meta(true).platformRows).toBe('rebuilt');
    expect(meta(false).platformRows).toBe('none');
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toContain("lines.append('  PLATFORM ROWS ' + platform_rows_says(PR))");
    expect(py).toContain('run the replay with --platform-rows');
  });

  it('C: the Horse-only hands are left out only by name, never by a short number', () => {
    const sh = read('scripts/ops/horse-option-guard-replay.sh');
    expect(sh).toContain('if [ "$HODAYS" -gt 0 ]; then');
    expect(sh).toContain('[ "$HODAYS" -ge 4 ] || {');
    expect(read('scripts/ops/horse-option-guard-replay.py')).toContain(
      'WITHOUT the Horse-only hands (--horse-only-days 0)'
    );
  });
});
