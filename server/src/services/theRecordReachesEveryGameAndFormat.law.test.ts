/**
 * LAW (2026-12-28, shared memory swarm, worker shm-store3): THE PLATFORM'S RECORD OF A PLAYER REACHES EVERY GAME AND
 * FORMAT THAT HAS A READER, OR THE GAME AND FORMAT IS LISTED WITH THE REASON IT DOES NOT; A STORED PROFILE BUILT FROM
 * N HANDS HOLDS N HANDS FILED BY SITUATION; AND BOTH ARE COUNTED LIVE WITH AN ALERT.
 *
 * Root cause: docs/horse-root-causes.d/the-shared-record-was-kept-only-while-a-dead-option-was-on.md. On Dec 27 2026
 * 0 of 3,957 stored profiles held a by-situation section and the lifetime record was handed to a deciding Horse in
 * PLO4/PLO5 cash and a few Hold'em cash streets only: 0 of 22,917 Hold'em tournament first decisions, 0 of 45 Omaha
 * tournament ones, 0 of 66 six-card Omaha ones. Nothing failed, because no test asked "who is handed it" over every
 * game and format, no count existed, and every reader's own test armed its own option first.
 *
 * Every input comes from the real producer: the store armed through armOpponentHudFromSwitch (or, for a consumer
 * list that is still empty, through the store's own setter), hands through opponentHudOnAcceptedHand, the packets
 * through opponentHudSnapshotField / opponentRecordSnapshotField, the saved row through the store's own persist.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUD_ALERT_WINDOW_MS,
  HUD_OMAHA_TOURNAMENT_CONSUMERS,
  MEMORY_DELIVERY_ALERT_MIN_DECISIONS,
  OPPONENT_MEMORY_DELIVERY,
  OPPONENT_RECORD_SIX_CARD_CONSUMERS,
  OpponentHudStore,
  RECORD_READBACK_MAX_FAILURES,
  RECORD_READBACK_MIN_ROWS,
  RECORD_READBACK_RETRY_MS,
  RECORD_READBACK_WARMUP_MS,
  RECORD_SECTIONS_ALERT_MIN_HANDS,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordHealthSnapshot,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type MemoryDeliveryCell,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  HUD_STORE_FAMILIES,
  setOpponentRecordSections,
  validHudProfile,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { MEMORY_VARIANTS } from '../engine/HorseOpponentMemory.js';
import {
  RECORD_FIELDS,
  RECORD_MODES,
  RECORD_RING_HANDS,
  RECORD_SECTIONS_MAX_BYTES,
  RECORD_SIZES,
  RECORD_SPEEDS,
  applyRecordHand,
  applyRecordPf,
  applyRecordStyle,
  emptyRecordPfCell,
  emptyRecordSections,
  recordSectionsBytesBound,
  validRecordSections,
} from '../engine/opponentRecord/OpponentRecordSections.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const MODES = ['cash', 'tournament'] as const;
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;
/** a public heads-up hand of `variant` between players 1 and 2: 1 opens, 2 folds or calls */
function row(id: number, variant: string, tournament = false) {
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1000).toISOString(),
    game_variant: variant,
    tournament_id: tournament ? '70000000-0000-4000-8000-000000000001' : null,
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [1, 2].map((u, i) => ({ seat: i + 1, userId: U(u), stack: 400 })),
    actions: [
      { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(2), stage: 'preflop', action: id % 2 ? 'fold' : 'call', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(1), amount: 8 }],
  };
}
/**
 * a public heads-up TOURNAMENT hand played to a showdown. Player 1 (button) bets when checked to on the turn and the
 * river (`barrels` false), or bets the flop and the turn and checks the river back (`barrels` true); player 2 calls.
 */
function showdownRow(id: number, variant: string, barrels: boolean) {
  const acts: Array<[string, number, string, number]> = [
    ['preflop', 1, 'sb', 1],
    ['preflop', 2, 'bb', 2],
    ['preflop', 1, 'call', 1],
    ['preflop', 2, 'check', 0],
    ['flop', 2, 'check', 0],
    ...(barrels
      ? ([
          ['flop', 1, 'bet', 3],
          ['flop', 2, 'call', 3],
          ['turn', 2, 'check', 0],
          ['turn', 1, 'bet', 8],
          ['turn', 2, 'call', 8],
          ['river', 2, 'check', 0],
          ['river', 1, 'check', 0],
        ] as Array<[string, number, string, number]>)
      : ([
          ['flop', 1, 'check', 0],
          ['turn', 2, 'check', 0],
          ['turn', 1, 'bet', 3],
          ['turn', 2, 'call', 3],
          ['river', 2, 'check', 0],
          ['river', 1, 'bet', 10],
          ['river', 2, 'call', 10],
        ] as Array<[string, number, string, number]>)),
  ];
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1000).toISOString(),
    game_variant: variant,
    tournament_id: '70000000-0000-4000-8000-000000000001',
    big_blind: 2,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players: [1, 2].map((u) => ({ seat: u, userId: U(u), username: `u${u}`, stack: 400 })),
    actions: acts.map(([stage, seat, action, amount], i) => ({
      seat,
      userId: U(seat),
      stage,
      action,
      amount,
      timestamp: i,
    })),
    community_cards: ['9h', '8h', '7h', 'Kd', '2s'],
    showdown: [
      { seat: 1, user_id: U(1), mucked: false, hand_name: 'Straight', reveal_order: 0 },
      { seat: 2, user_id: U(2), mucked: true, hand_name: null, reveal_order: 1 },
    ],
    winners: [{ userId: U(1), amount: 20 }],
  };
}
interface Harness {
  deps: OpponentHudStoreDeps;
  saved: Map<string, { hands: number; profile: unknown }>;
  alerts: Array<[string, boolean, string]>;
}
function harness(): Harness {
  const stored = new Map<string, HudStoredRow>();
  for (const fam of HUD_STORE_FAMILIES)
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    } as HudStoredRow);
  const saved = new Map<string, { hands: number; profile: unknown }>();
  const alerts: Array<[string, boolean, string]> = [];
  return {
    saved,
    alerts,
    deps: {
      async read(ids, family) {
        return ids.flatMap((u) => {
          const r = stored.get(`${family}|${u}`);
          return r ? [r] : [];
        });
      },
      async recent() {
        return [];
      },
      async upsert(rows) {
        for (const r of rows as {
          user_id: string;
          family: string;
          hands: number;
          profile: unknown;
        }[])
          saved.set(`${r.family}|${r.user_id}`, { hands: r.hands, profile: r.profile });
        return [];
      },
      storeFamilies: async () => ['plo6'],
      alert(name, firing, summary) {
        alerts.push([name, firing, summary]);
      },
      now: () => T0 + 100_000,
    },
  };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const config = (options: Record<string, string>) => ({
  status: 'ok',
  config: { version: 2, style: { version: 1, options: {} }, options },
});
const gs = (variant: string, mode: (typeof MODES)[number], stage: string) => ({
  gameVariant: variant,
  gameMode: mode,
  ...(mode === 'tournament' ? { tournament: { id: 't' } } : {}),
  stage,
  bigBlind: 2,
  players: [
    { user_id: U(1), seat: 1 },
    { user_id: U(2), seat: 2 },
  ],
  dealtSeatIds: [1, 2],
  publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
});
/** which packets a heads-up decision of this game and format is handed on at least one street, now */
function handed(variant: string, mode: (typeof MODES)[number]): { record: boolean; hud: boolean } {
  let record = false;
  let hud = false;
  for (const stage of STREETS) {
    const g = gs(variant, mode, stage);
    if (opponentHudSnapshotField(g, U(2), T0 + 100_000).opponentHud) hud = true;
    if (opponentRecordSnapshotField(g, U(2)).opponentRecord) record = true;
  }
  return { record, hud };
}
/** a running store with one consumer state, both players warm in every family it keeps */
async function running(
  options: Record<string, string>,
  setters: { omahaTournament?: boolean; sixCard?: boolean; playerHud?: boolean } = {}
): Promise<{ store: OpponentHudStore; h: Harness }> {
  const h = harness();
  const store = new OpponentHudStore(h.deps);
  setOpponentHudStoreForTest(store);
  armOpponentHudFromSwitch(config(options));
  if (setters.playerHud) store.setPlayerHudReason(true);
  if (setters.sixCard) store.setSixCardRecordConsumer(true);
  if (setters.omahaTournament) {
    store.setOmahaTournamentConsumer(true);
    store.setArmed(true);
  }
  await flush();
  for (const fam of HUD_STORE_FAMILIES) warmOpponentHudSeats([U(1), U(2)], fam, false, 'sit');
  await flush();
  return { store, h };
}
afterEach(() => {
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
});

const cells = (): Array<[string, (typeof MODES)[number], 'record' | 'hud', MemoryDeliveryCell]> =>
  MEMORY_VARIANTS.flatMap((v) =>
    MODES.flatMap((m) => {
      const r = OPPONENT_MEMORY_DELIVERY[`${v}.${m}`]!;
      return [
        [v, m, 'record', r.record],
        [v, m, 'hud', r.hud],
      ] as Array<[string, (typeof MODES)[number], 'record' | 'hud', MemoryDeliveryCell]>;
    })
  );

describe('every game and format is handed the record or says why not', () => {
  it('every game variant the Horse memory knows has a cash row and a tournament row, and no row is for a game it does not know', () => {
    const want = MEMORY_VARIANTS.flatMap((v) => MODES.map((m) => `${v}.${m}`)).sort();
    expect(Object.keys(OPPONENT_MEMORY_DELIVERY).sort()).toEqual(want);
  });
  it('a cell names its readers, or who an empty list is waiting for, or the reason nothing is handed', () => {
    for (const [v, m, which, cell] of cells()) {
      const at = `${v}.${m}.${which}`;
      if ('none' in cell) {
        expect(cell.none.length, at).toBeGreaterThan(30);
        continue;
      }
      expect(Array.isArray(cell.consumers), at).toBe(true);
      if (cell.consumers.length === 0) expect((cell.awaiting ?? '').length, at).toBeGreaterThan(30);
      else expect(cell.awaiting, at).toBeUndefined();
    }
  });
  it('the games the owner ordered (Hold`em and Omaha PLO4, PLO5, PLO6; cash and tournaments) all have a road for the record', () => {
    for (const v of ['nlh', 'plo4', 'plo5', 'plo6'])
      for (const m of MODES)
        expect('consumers' in OPPONENT_MEMORY_DELIVERY[`${v}.${m}`]!.record, `${v}.${m}`).toBe(
          true
        );
    for (const v of ['nlh', 'plo4', 'plo5'])
      for (const m of MODES)
        expect('consumers' in OPPONENT_MEMORY_DELIVERY[`${v}.${m}`]!.hud, `${v}.${m}`).toBe(true);
  });
  it('with the store running and no reader on, no decision of any game or format is handed anything', async () => {
    await running({}, { playerHud: true });
    for (const v of MEMORY_VARIANTS)
      for (const m of MODES)
        expect(handed(v, m), `${v}.${m}`).toEqual({ record: false, hud: false });
  });
  it('each listed reader, switched on alone, gets its packet to its game and format', async () => {
    const pairs = new Map<string, Array<[string, (typeof MODES)[number], 'record' | 'hud']>>();
    for (const [v, m, which, cell] of cells()) {
      if (!('consumers' in cell)) continue;
      for (const name of cell.consumers) {
        if (!pairs.has(name)) pairs.set(name, []);
        pairs.get(name)!.push([v, m, which]);
      }
    }
    expect(pairs.size).toBeGreaterThan(10);
    // a reader counts as present in any state that is not off; a name that no state can switch (a reader that can
    // never be present) fails here: that is how delivery came to hang on a dead option
    for (const [name, wants] of pairs) {
      const got = new Set<string>();
      for (const state of ['on', 'shadow']) {
        await running({ [name]: state });
        for (const [v, m, which] of wants) if (handed(v, m)[which]) got.add(`${v}.${m}.${which}`);
        setOpponentHudStoreForTest(null);
        setOpponentRecordSections(false);
      }
      for (const [v, m, which] of wants)
        expect(got.has(`${v}.${m}.${which}`), `${name} -> ${v}.${m}.${which}`).toBe(true);
    }
  });
  it('a list that is still empty has a working road: Omaha tournaments get the HUD packet and six-card Omaha the record through the store`s own switch, and nothing without it', async () => {
    // if a reader has been added to a list, the test above proves it; this one proves the road before any reader
    await running({}, { playerHud: true, omahaTournament: true, sixCard: true });
    for (const v of ['plo4', 'plo5']) {
      expect(handed(v, 'tournament').hud, v).toBe(true);
      // the Omaha tournament switch hands nothing to cash, and no record
      expect(handed(v, 'cash'), v).toEqual({ record: false, hud: false });
      expect(handed(v, 'tournament').record, v).toBe(false);
    }
    for (const m of MODES) expect(handed('plo6', m), m).toEqual({ record: true, hud: false });
    expect(handed('nlh', 'tournament')).toEqual({ record: false, hud: false });
    // the by-size postflop counters a tournament price needs are in that packet
    for (let i = 1; i <= 12; i++) opponentHudOnAcceptedHand(row(i, 'plo4', true));
    await flush();
    const packet = opponentHudSnapshotField(
      gs('plo4', 'tournament', 'river'),
      U(2),
      T0 + 100_000
    ).opponentHud!;
    expect(JSON.stringify(packet)).toContain(U(1));
    expect(Array.isArray(HUD_OMAHA_TOURNAMENT_CONSUMERS)).toBe(true);
    expect(Array.isArray(OPPONENT_RECORD_SIX_CARD_CONSUMERS)).toBe(true);
  });
  it('the Omaha tournament packet holds the counters a tournament price reads, from tournament hands played to a showdown: bets when checked to, barrels, and what his shown bets were', async () => {
    for (const variant of ['plo4', 'plo5'] as const) {
      const { store } = await running({}, { playerHud: true, omahaTournament: true });
      for (let i = 1; i <= 6; i++) opponentHudOnAcceptedHand(showdownRow(i, variant, i % 2 === 0));
      await flush();
      const life = store.profile(U(1), variant)!.life;
      // the player's own lifetime counts hold each statistic (the fixture really produced it) ...
      const wanted = ['t.betCk', 'r.betCk', 't.barrel', 'r.barrel', 'sd.strong.t', 'sd.strong.r'];
      for (const stat of wanted)
        expect(life[stat]?.[0] ?? 0, `${variant} life ${stat}`).toBeGreaterThan(0);
      // ... and the packet a TOURNAMENT decision is handed carries every one of them, on every street
      for (const stage of STREETS) {
        const opp = opponentHudSnapshotField(gs(variant, 'tournament', stage), U(2), T0 + 100_000)
          .opponentHud?.opp[U(1)];
        expect(opp, `${variant} ${stage}`).toBeDefined();
        for (const stat of wanted)
          expect(opp!.eff[stat]?.[0] ?? 0, `${variant} ${stage} ${stat}`).toBeGreaterThan(0);
        // every statistic the profile has counted travels, not only the decision street's
        for (const stat of Object.keys(life))
          if ((life[stat]?.[0] ?? 0) >= 1)
            expect(opp!.eff[stat], `${variant} ${stage} ${stat}`).toBeDefined();
      }
      // what his shown bets were: the strong share of big bets and of each shown line are counted too
      const keys = Object.keys(life);
      expect(
        keys.filter((k) => k.startsWith('sd.strongBig.')),
        variant
      ).not.toEqual([]);
      expect(
        keys.filter((k) => /^vs\.(t|r)\.(stab|lead|raise)\.(sm|bg)$/.test(k)),
        variant
      ).not.toEqual([]);
      setOpponentHudStoreForTest(null);
      setOpponentRecordSections(false);
    }
  });
  it('a `none` cell is handed nothing with every reader and every switch on', async () => {
    const all: Record<string, string> = {};
    for (const [, , , cell] of cells())
      if ('consumers' in cell) for (const n of cell.consumers) all[n] = 'on';
    await running(all, { playerHud: true, omahaTournament: true, sixCard: true });
    for (const [v, m, which, cell] of cells())
      if ('none' in cell) expect(handed(v, m)[which], `${v}.${m}.${which}`).toBe(false);
  });
});

describe('a stored profile built from N hands holds N hands filed by situation', () => {
  it('the saved row of a player holds every one of his hands in a section, in every game the store keeps, cash and tournament', async () => {
    for (const fam of HUD_STORE_FAMILIES) {
      const { store, h } = await running({ omahaOpponentLifetimeHud: 'on' });
      const N = 37;
      for (let i = 1; i <= N; i++) opponentHudOnAcceptedHand(row(i, fam, i > 20));
      await flush();
      await store.persist(true);
      await flush();
      const saved = h.saved.get(`${fam}|${U(1)}`);
      expect(saved, fam).toBeDefined();
      expect(saved!.hands, fam).toBe(N);
      const profile = JSON.parse(JSON.stringify(saved!.profile)) as OpponentHudProfile;
      expect(validHudProfile({ ...profile }), fam).toBe(true);
      const sections = Object.values(profile.orec?.ctx ?? {});
      expect(sections.length, fam).toBe(2);
      expect(
        sections.reduce((n, sec) => n + (sec?.ring.length ?? 0), 0),
        fam
      ).toBe(N);
      expect(profile.orec?.since, fam).toBe(T0 + 1000);
      expect(store.stats().withSections, fam).toBeGreaterThanOrEqual(2);
      expect(store.sectionCounts(), fam).toEqual({ applied: 2 * N, filed: 2 * N });
      setOpponentHudStoreForTest(null);
      setOpponentRecordSections(false);
    }
  });
  it('the row ceiling still holds with the preflop entry counters: every situation full, ten million of every count', () => {
    const s = emptyRecordSections();
    const inc = RECORD_FIELDS.map(() => 12);
    for (const mode of RECORD_MODES)
      for (const size of RECORD_SIZES)
        for (const speed of RECORD_SPEEDS) {
          const ctx = { mode, size, speed };
          for (let i = 0; i < RECORD_RING_HANDS; i++)
            applyRecordHand(s, ctx, T0 + i * 1000, `abcdef${String(100000 + i)}`, inc);
          const sec = s.ctx[`${mode}.${size}.${speed}`]!;
          sec.life = sec.life.map(() => 10_000_000);
          const big = {
            aggr: 10_000_000,
            passive: 10_000_000,
            raiseOpps: 10_000_000,
            raises: 10_000_000,
          };
          for (const bucket of ['small', 'medium', 'large', 'overbet'] as const)
            applyRecordStyle(
              s,
              ctx,
              { flop: big, turn: big, river: big },
              { bucket, shown: true, strong: true }
            );
          const cell = emptyRecordPfCell();
          cell.s = cell.s.map(() => 10_000_000);
          cell.b = cell.b.map((band) => band.map(() => 10_000_000));
          applyRecordPf(s, ctx, cell);
        }
    expect(Object.keys(s.pf?.ctx ?? {}).length).toBe(12);
    expect(validRecordSections(JSON.parse(JSON.stringify(s)))).toBe(true);
    const bytes = Buffer.byteLength(JSON.stringify(s));
    expect(bytes).toBeLessThanOrEqual(recordSectionsBytesBound(s));
    expect(recordSectionsBytesBound(s)).toBeLessThanOrEqual(RECORD_SECTIONS_MAX_BYTES);
  });
  it('hands applied with nothing filed raise OpponentRecordSectionsNotKept; filed hands do not', async () => {
    const { store, h } = await running({ omahaOpponentLifetimeHud: 'on' });
    // the fault of Dec 27: the store runs and the sections are off
    setOpponentRecordSections(false);
    for (let i = 1; i <= RECORD_SECTIONS_ALERT_MIN_HANDS; i++)
      opponentHudOnAcceptedHand(row(i, 'plo4'));
    await flush();
    expect(store.sectionCounts().filed).toBe(0);
    store.tickAlerts();
    expect(h.alerts.filter((a) => a[0] === 'OpponentRecordSectionsNotKept')).toEqual([
      ['OpponentRecordSectionsNotKept', true, expect.stringContaining('none was filed')],
    ]);
    setOpponentRecordSections(true);
    for (let i = 100; i <= 100 + RECORD_SECTIONS_ALERT_MIN_HANDS; i++)
      opponentHudOnAcceptedHand(row(i, 'plo4'));
    await flush();
    store.tickAlerts();
    expect(h.alerts.filter((a) => a[0] === 'OpponentRecordSectionsNotKept').pop()?.[1]).toBe(false);
  });
});

describe('a few stored rows are read back every day and an empty record is an alert', () => {
  /** a store that has run past its warm-up, whose database answers `rowsOf(family)` */
  async function readBack(rowsOf: (family: string) => unknown[]) {
    const { store, h } = await running({ omahaOpponentLifetimeHud: 'on' });
    const asked: Array<[string, string, number]> = [];
    let now = T0 + 100_000;
    h.deps.now = () => now;
    h.deps.recent = async (family, since, _after, limit) => {
      asked.push([family, since, limit]);
      return rowsOf(family) as HudStoredRow[];
    };
    const later = async (ms: number) => {
      now += ms;
      await store.readBackStoredRecords();
    };
    const raised = () => h.alerts.filter((a) => a[0] === 'OpponentRecordStoredEmpty');
    return { store, h, asked, later, raised };
  }
  /** what the store itself saves after 12 hands of `family` with the record kept, or not kept */
  async function savedProfile(family: string, kept: boolean): Promise<unknown> {
    const { store, h } = await running({ omahaOpponentLifetimeHud: 'on' });
    if (!kept) setOpponentRecordSections(false);
    for (let i = 1; i <= 12; i++) opponentHudOnAcceptedHand(row(i, family));
    await flush();
    await store.persist(true);
    await flush();
    const p = JSON.parse(JSON.stringify(h.saved.get(`${family}|${U(1)}`)!.profile)) as unknown;
    setOpponentHudStoreForTest(null);
    setOpponentRecordSections(false);
    return p;
  }
  const rowsFrom = (family: string, profile: unknown, n: number) => [
    { user_id: '#sync', family, version: 1, hands: 0, wm_ms: T0, profile: {} },
    { user_id: '*', family, version: 1, hands: 0, wm_ms: T0, profile: {} },
    ...Array.from({ length: n }, (_, i) => ({
      user_id: U(100 + i),
      family,
      version: 1,
      hands: 12,
      wm_ms: T0,
      profile,
    })),
  ];

  it('rows as production held them on Dec 27 (hands counted, none by situation) raise the alert and name the game; filed rows resolve it the next day', async () => {
    const good = await savedProfile('plo4', true);
    const bad = await savedProfile('plo4', false);
    let plo4: unknown = bad;
    const r = await readBack((f) => rowsFrom(f, f === 'plo4' ? plo4 : good, 8));
    await r.later(RECORD_READBACK_WARMUP_MS - 1);
    expect(r.asked, 'not before the warm-up').toEqual([]);
    await r.later(1);
    expect(r.asked.map((x) => x[0]).sort()).toEqual([...HUD_STORE_FAMILIES].sort());
    expect(r.store.recordReadBacks()['plo4']).toMatchObject({
      rows: 8,
      filed: 0,
      verdict: 'empty',
    });
    expect(r.store.recordReadBacks()['plo6']).toMatchObject({ rows: 8, filed: 8, verdict: 'kept' });
    expect(r.raised()).toEqual([
      ['OpponentRecordStoredEmpty', true, 'plo4: 0 of 8 stored rows hold hands by situation'],
    ]);
    // judged once a day
    await r.later(RECORD_READBACK_RETRY_MS);
    expect(r.asked.length).toBe(HUD_STORE_FAMILIES.length);
    plo4 = good;
    await r.later(24 * 3600_000);
    expect(r.asked.length).toBe(2 * HUD_STORE_FAMILIES.length);
    expect(r.raised().pop()?.[1]).toBe(false);
  });
  it('a game with too few saved rows is not judged and is asked again; a game being played with no saved row at all is an alert', async () => {
    const good = await savedProfile('plo4', true);
    let n = RECORD_READBACK_MIN_ROWS - 1;
    const r = await readBack((f) => rowsFrom(f, good, f === 'nlh' ? n : 8));
    await r.later(RECORD_READBACK_WARMUP_MS);
    expect(r.store.recordReadBacks()['nlh']?.verdict).toBe('too_few_rows');
    expect(r.raised()).toEqual([]);
    n = 8;
    await r.later(RECORD_READBACK_RETRY_MS);
    expect(r.asked.filter((x) => x[0] === 'nlh').length).toBe(2);
    expect(r.asked.filter((x) => x[0] === 'plo4').length).toBe(1);
    expect(r.store.recordReadBacks()['nlh']?.verdict).toBe('kept');

    const s = await readBack((f) => rowsFrom(f, good, f === 'plo5' ? 0 : 8));
    for (let i = 1; i <= RECORD_SECTIONS_ALERT_MIN_HANDS; i++)
      opponentHudOnAcceptedHand(row(i, 'plo5'));
    await flush();
    await s.later(RECORD_READBACK_WARMUP_MS);
    expect(s.raised()).toEqual([
      ['OpponentRecordStoredEmpty', true, 'plo5: 0 of 0 stored rows hold hands by situation'],
    ]);
  });
  it('a read that fails is never reported as kept; three in a row are the alert, and a good read resolves it', async () => {
    const good = await savedProfile('plo4', true);
    let down = true;
    const r = await readBack((f) => {
      if (down) throw new Error('database unreachable');
      return rowsFrom(f, good, 8);
    });
    await r.later(RECORD_READBACK_WARMUP_MS);
    for (let i = 1; i < RECORD_READBACK_MAX_FAILURES; i++) {
      expect(r.raised(), `after ${i}`).toEqual([]);
      await r.later(RECORD_READBACK_RETRY_MS);
    }
    expect(r.store.recordReadBacks()).toEqual({});
    expect(r.raised().pop()?.[1]).toBe(true);
    expect(r.raised().pop()?.[2]).toContain('could not be read back 3 times');
    down = false;
    await r.later(RECORD_READBACK_RETRY_MS);
    expect(r.raised().pop()?.[1]).toBe(false);
  });
  it('the store asks by itself: the read-back runs on its five-minute timer', async () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const store = new OpponentHudStore(harness().deps);
      const spy = vi.spyOn(store, 'readBackStoredRecords').mockResolvedValue();
      store.start();
      await vi.advanceTimersByTimeAsync(HUD_ALERT_WINDOW_MS);
      store.stop();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('who was handed what is counted by game and format, with an alert when a reader is on and nothing arrives', () => {
  it('every decision snapshot is counted once, and the packets it was handed', async () => {
    const { store } = await running({
      omahaOpponentLifetimeHud: 'on',
      opponentRecordIsOnePerPlayer: 'shadow',
    });
    for (let i = 0; i < 5; i++) handed('plo4', 'cash');
    handed('plo4', 'tournament');
    handed('nlh', 'tournament');
    handed('plo6', 'cash');
    handed('short_deck', 'cash');
    const c = store.deliveryCounts();
    // four streets a call; PLO4 cash and tournaments are handed both packets on every one under omahaOpponentLifetimeHud
    expect(c['plo4.cash']).toEqual({ asked: 20, record: 20, hud: 20, recordDue: 20, hudDue: 20 });
    expect(c['plo4.tournament']).toEqual({ asked: 4, record: 4, hud: 4, recordDue: 4, hudDue: 4 });
    expect(c['nlh.tournament']).toEqual({ asked: 4, record: 4, hud: 4, recordDue: 4, hudDue: 4 });
    expect(c['plo6.cash']).toEqual({ asked: 4, record: 0, hud: 0, recordDue: 0, hudDue: 0 });
    // a game the store keeps no profile for is not counted at all
    expect(Object.keys(c).sort()).toEqual([
      'nlh.tournament',
      'plo4.cash',
      'plo4.tournament',
      'plo6.cash',
    ]);
  });
  it('a game and format whose reader is on and that was handed nothing in a whole window raises OpponentRecordNotDelivered, by name; one below the minimum does not; a delivered one resolves it', async () => {
    const { store, h } = await running({ omahaOpponentLifetimeHud: 'on' });
    const due = { record: true, hud: true };
    for (let i = 0; i < MEMORY_DELIVERY_ALERT_MIN_DECISIONS - 1; i++)
      store.noteDecisionDelivery('nlh', 'tournament', 'asked', due);
    store.tickAlerts();
    expect(h.alerts.filter((a) => a[0] === 'OpponentRecordNotDelivered')).toEqual([]);
    for (let i = 0; i < MEMORY_DELIVERY_ALERT_MIN_DECISIONS; i++)
      store.noteDecisionDelivery('nlh', 'tournament', 'asked', due);
    for (let i = 0; i < MEMORY_DELIVERY_ALERT_MIN_DECISIONS; i++)
      store.noteDecisionDelivery('nlh', 'tournament', 'hud');
    store.tickAlerts();
    const raised = h.alerts.filter((a) => a[0] === 'OpponentRecordNotDelivered');
    expect(raised.length).toBe(1);
    expect(raised[0]![1]).toBe(true);
    expect(raised[0]![2]).toContain(
      `nlh.tournament record 0 of ${MEMORY_DELIVERY_ALERT_MIN_DECISIONS}`
    );
    expect(raised[0]![2]).not.toContain('HUD 0');
    // the next window: decisions asked and handed
    for (let i = 0; i < MEMORY_DELIVERY_ALERT_MIN_DECISIONS; i++) {
      store.noteDecisionDelivery('nlh', 'tournament', 'asked', due);
      store.noteDecisionDelivery('nlh', 'tournament', 'record');
      store.noteDecisionDelivery('nlh', 'tournament', 'hud');
    }
    store.tickAlerts();
    expect(h.alerts.filter((a) => a[0] === 'OpponentRecordNotDelivered').pop()?.[1]).toBe(false);
  });
  it('the counts are on /health: what was handed, what was filed and the last read-back, with no player in them', async () => {
    setOpponentHudStoreForTest(null);
    expect(opponentRecordHealthSnapshot()).toBeNull();
    const { store } = await running({
      omahaOpponentLifetimeHud: 'on',
      opponentRecordIsOnePerPlayer: 'shadow',
    });
    for (let i = 1; i <= 3; i++) opponentHudOnAcceptedHand(row(i, 'plo4'));
    await flush();
    handed('plo4', 'cash');
    const health = opponentRecordHealthSnapshot()!;
    expect(health).toEqual({
      running: true,
      sections: { applied: 6, filed: 6 },
      delivered: { 'plo4.cash': store.deliveryCounts()['plo4.cash'] },
      readBack: {},
    });
    expect(health.delivered['plo4.cash']).toMatchObject({ asked: 4, record: 4, hud: 4 });
    expect(JSON.stringify(health)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    // the payload really carries it
    const server = readFileSync(new URL('../GameServer.ts', import.meta.url), 'utf8');
    expect(server).toContain('opponentRecord: opponentRecordHealthSnapshot(),');
  });
  it('a store that is not running counts nothing', async () => {
    const h = harness();
    const store = new OpponentHudStore(h.deps);
    setOpponentHudStoreForTest(store);
    handed('plo4', 'cash');
    expect(store.deliveryCounts()).toEqual({});
  });
});
