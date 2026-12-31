/**
 * LAW: A TABLE START READS ITS NEWEST HANDS ONCE, AND THE SEED STAYS FATAL
 * WHILE THE BUTTON STAYS BEST EFFORT (December 31 2026).
 *
 * Every table start read the newest hand_history rows of its table twice,
 * back to back: the hand number (seedHandCountFromHistory, fatal) and the
 * button of the last two hands (restoreButtonFromHistory, best effort). A
 * resumed 83-table tournament did that through its own database lane.
 *
 *  1. When the one wider read answers, it is the only hand_history read of
 *     the two steps, and the table comes back exactly as two reads left it.
 *  2. The seed is fatal: a hand number is taken only from a read that
 *     answered and validated. When the one read does not answer, the seed's
 *     own narrow read runs with its own failure.
 *  3. The button is best effort: handed rows are consumed once; without them
 *     it reads for itself and a failure only warns.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from './ServerTableEngine.js';
import { supabase } from '../services/supabase.js';

const TABLE = 'f76f9d68-0000-4000-8000-000000000002';
const WIDE = 'hand_number, button_seat, players, actions';
const SEED = 'hand_number';
const BUTTON = 'button_seat, players, actions';

type Answer = { data: unknown; error: unknown } | Error;

/** The last two settled hands of a six-handed table, newest first. */
const HANDS = [
  {
    hand_number: 4812,
    button_seat: 3,
    players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: `u${seat}` })),
    actions: [
      { seat: 4, action: 'sb', origin: 'forced' },
      { seat: 5, action: 'bb', origin: 'forced' },
      { seat: 6, action: 'fold' },
    ],
  },
  {
    hand_number: 4811,
    button_seat: 2,
    players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: `u${seat}` })),
    actions: [
      { seat: 3, action: 'sb', origin: 'forced' },
      { seat: 4, action: 'bb', origin: 'forced' },
    ],
  },
];
/** A dead small blind: the newest hand has a big blind post and no small blind post. */
const DEAD_SB = [{ ...HANDS[0], actions: [{ seat: 5, action: 'bb', origin: 'forced' }] }, HANDS[1]];

function database(answers: Partial<Record<string, Answer>>) {
  const reads: string[] = [];
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    let columns = '';
    const settle = (single: boolean) => {
      reads.push(`${table}:${columns}`);
      const answer = answers[columns];
      if (answer instanceof Error) throw answer;
      if (!answer) return { data: single ? null : [], error: null };
      if (single && Array.isArray(answer.data))
        return { data: answer.data[0] ?? null, error: answer.error };
      return answer;
    };
    const q: any = {
      select: (value: string) => {
        columns = value;
        return q;
      },
      eq: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => settle(true),
      then: (resolve: any, reject: any) =>
        new Promise((done) => done(settle(false))).then(resolve, reject),
    };
    return q;
  }) as any);
  return reads;
}

function engine() {
  const e = new ServerTableEngine(TABLE) as any;
  e.lifecycleCanMutate = () => true;
  e.sleep = async () => {};
  return e;
}

const restored = (e: any) => ({
  handCount: e.handCount,
  lastButtonSeat: e.lastButtonSeat,
  lastBigBlindSeat: e.lastBigBlindSeat,
  lastSmallBlindSeat: e.lastSmallBlindSeat,
  occupants: [...e.previousHandOccupants.entries()],
});

async function start(e: any) {
  await e.seedHandCountFromHistory();
  await e.restoreButtonFromHistory();
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('one read answers both', () => {
  it('reads hand_history once and restores the hand number, button and blinds', async () => {
    const reads = database({ [WIDE]: { data: HANDS, error: null } });
    const e = engine();
    await start(e);
    expect(reads).toEqual([`hand_history:${WIDE}`]);
    expect(restored(e)).toMatchObject({
      handCount: 4812,
      lastButtonSeat: 3,
      lastBigBlindSeat: 5,
      lastSmallBlindSeat: 4,
    });
    expect(e.previousHandOccupants.get(6)).toBe('u6');
    e.preciseTimer?.dispose?.();
  });

  it.each([
    ['six-handed', HANDS],
    ['a dead small blind', DEAD_SB],
    ['one hand ever dealt', [HANDS[1]]],
    ['a table that never dealt', []],
  ])('leaves the table exactly as the two separate reads did: %s', async (_name, hands) => {
    // The two reads, as before: the one wider read does not answer.
    const before = database({
      [WIDE]: { data: null, error: { message: 'unavailable' } },
      [SEED]: { data: hands, error: null },
      [BUTTON]: { data: hands, error: null },
    });
    const two = engine();
    await start(two);
    expect(before).toEqual([
      `hand_history:${WIDE}`,
      `hand_history:${SEED}`,
      `hand_history:${BUTTON}`,
    ]);
    vi.mocked(supabase.from).mockRestore();
    const after = database({ [WIDE]: { data: hands, error: null } });
    const one = engine();
    await start(one);
    expect(after).toEqual([`hand_history:${WIDE}`]);
    expect(restored(one)).toEqual(restored(two));
    two.preciseTimer?.dispose?.();
    one.preciseTimer?.dispose?.();
  });
});

describe('the seed stays fatal', () => {
  it.each([
    ['an error', { data: null, error: { message: 'unavailable' } } as Answer],
    ['a throw', new Error('socket hang up') as Answer],
    ['an answer that is not rows', { data: { hand_number: 7 }, error: null } as Answer],
  ])(
    'when the one read gives %s the seed makes its own read, and its failure stops the start',
    async (_n, wide) => {
      const reads = database({
        [WIDE]: wide,
        [SEED]: { data: null, error: new Error('history unavailable') },
      });
      const e = engine();
      await expect(e.seedHandCountFromHistory()).rejects.toThrow(/history unavailable/);
      expect(reads).toEqual([`hand_history:${WIDE}`, `hand_history:${SEED}`]);
      expect(e.handCount).toBe(0);
      expect(e.newestHandsReadAtStart).toBe(null);
      e.preciseTimer?.dispose?.();
    }
  );

  it('a hand number that is not valid stops the start, from either read, and hands the button nothing', async () => {
    for (const answers of [
      { [WIDE]: { data: [{ ...HANDS[0], hand_number: -1 }], error: null } },
      {
        [WIDE]: { data: null, error: { message: 'unavailable' } },
        [SEED]: { data: [{ hand_number: -1 }], error: null },
      },
      { [WIDE]: { data: [{ button_seat: 3 }], error: null } },
    ]) {
      database(answers);
      const e = engine();
      await expect(e.seedHandCountFromHistory()).rejects.toThrow(/Invalid persisted hand number/);
      expect(e.newestHandsReadAtStart).toBe(null);
      vi.mocked(supabase.from).mockRestore();
      e.preciseTimer?.dispose?.();
    }
  });

  it('a start that was fenced during the read takes nothing from it', async () => {
    database({ [WIDE]: { data: HANDS, error: null } });
    const e = engine();
    e.lifecycleCanMutate = () => false;
    await e.seedHandCountFromHistory();
    expect(e.handCount).toBe(0);
    expect(e.newestHandsReadAtStart).toBe(null);
    e.preciseTimer?.dispose?.();
  });
});

describe('the button stays best effort', () => {
  it('without handed rows it reads for itself, and a failure only warns', async () => {
    const reads = database({
      [WIDE]: { data: null, error: { message: 'unavailable' } },
      [SEED]: { data: HANDS, error: null },
      [BUTTON]: { data: null, error: { message: 'statement timeout' } },
    });
    const e = engine();
    await expect(start(e)).resolves.toBeUndefined();
    expect(reads).toEqual([
      `hand_history:${WIDE}`,
      `hand_history:${SEED}`,
      `hand_history:${BUTTON}`,
    ]);
    expect(e.handCount).toBe(4812);
    expect(e.lastButtonSeat).toBe(0);
    e.preciseTimer?.dispose?.();
  });

  it('a button read that throws never stops the start', async () => {
    database({
      [WIDE]: new Error('socket hang up'),
      [SEED]: { data: HANDS, error: null },
      [BUTTON]: new Error('socket hang up'),
    });
    const e = engine();
    await expect(start(e)).resolves.toBeUndefined();
    expect(e.handCount).toBe(4812);
    e.preciseTimer?.dispose?.();
  });

  it('handed rows are used once: a later restore reads for itself', async () => {
    const reads = database({
      [WIDE]: { data: HANDS, error: null },
      [BUTTON]: { data: [{ ...HANDS[0], button_seat: 6 }, HANDS[1]], error: null },
    });
    const e = engine();
    await start(e);
    expect(e.lastButtonSeat).toBe(3);
    // The retained-hand resume calls it again after a hand has settled.
    await e.restoreButtonFromHistory();
    expect(reads).toEqual([`hand_history:${WIDE}`, `hand_history:${BUTTON}`]);
    expect(e.lastButtonSeat).toBe(6);
    e.preciseTimer?.dispose?.();
  });

  it("a new seed never leaves an earlier start's rows for the button", async () => {
    database({ [WIDE]: { data: HANDS, error: null } });
    const e = engine();
    await e.seedHandCountFromHistory();
    expect(e.newestHandsReadAtStart).not.toBe(null);
    vi.mocked(supabase.from).mockRestore();
    database({
      [WIDE]: { data: null, error: { message: 'unavailable' } },
      [SEED]: { data: null, error: new Error('history unavailable') },
    });
    await expect(e.seedHandCountFromHistory()).rejects.toThrow();
    expect(e.newestHandsReadAtStart).toBe(null);
    e.preciseTimer?.dispose?.();
  });
});
