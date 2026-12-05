/**
 * BAR SJ6 / SJ6e (opponentRecordIsOnePerPlayer): a KNOWN player changes table every 5 hands; is he read and played on
 * hand 1 of every new table as at hand 200 of a table he never left? Offline (no database), test support only.
 *   npx tsx scripts/one-record-table-hop.ts <type maniac|honest|bluff> <run plo4|plo5|nlh|cross> <players> <out.jsonl>
 * env: OPTS_FILE {"opts": {...}} = the live switch rows (both arms); ON = base + opponentRecordIsOnePerPlayer.
 *
 * Model (BUILD.md SIM PLAN): every arm keeps the player-global state production keeps per player - his ONE record
 * (HorseGradeRecordFeed: the production writer functions, the record field installed before every Horse decision,
 * ON only), the lifetime HUD profiles (SparringHudStore: handRecordFromRow -> applyHudHandToProfiles, both arms, as
 * live with omahaOpponentLifetimeHud) and the lifetime street record - and the table-local state main keeps per
 * worker and memory domain: the HorseMind sandbox and the bet-read stores, one world for ring tables (one worker that
 * saw every ring table: the most favourable model of main) and one for Lightning (its own public memory domain).
 * Warm-up: 1,000 hands at the home game's full ring table. Stationary control for context C: the warm-up's world of
 * C's domain after 199 more hands at C. At every stint's hand 1 the SAME deal is also played in that control world
 * holding the mover's CURRENT player-global state (his record, HUD and street record are his, wherever he sits): the
 * table-local state is the only difference, so the record read must not see it (ON) and main's does (OFF).
 * Seeds: harnessStreamSeed(node, 9000 + player) (well mixed; never 1/7/42).
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
process.env.EQUITY_GOVERNOR ??= 'off';
process.env.SUPABASE_URL ??= 'https://supabase.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'offline-grading-no-database';
const { GradeWorld } = await import('../src/benchmark/HorseGradeHarness.js');
const L = await import('../src/benchmark/HorseLeague.js');
const F = await import('../src/benchmark/HorseGradeRecordFeed.js');
const { SparringHudStore, sparringBoardKeys } = await import('../src/benchmark/SparringHud.js');
const { HorseMind } = await import('../src/engine/HorseMind.js');
const { HORSE_HYBRID_PROFILES } = await import('../src/engine/HorseHybridProfile.js');
const { scoreHoldem, scoreOmahaHiPartial } = await import('../src/engine/HorseEval.js');
const { exploiterPopulation, exploiterSpotHelpers: H } =
  await import('../src/benchmark/ExploiterLeague.js');
const { humanCalibratedPreflopPercentile } =
  await import('../src/benchmark/HumanCalibratedPopulation.js');
const { harnessStreamSeed } = await import('../src/engine/harnessStreamSeed.js');
const { clearDecisionHud } = await import('../src/engine/opponentHud/OpponentHud.js');
const { clearDecisionRecord } =
  await import('../src/engine/opponentRecord/OpponentRecordDecision.js');
type Spot = import('../src/benchmark/HorseLeague.js').LeagueSeatSpot;
type Card = import('../src/types.js').Card;
type World = InstanceType<typeof GradeWorld>;
type Hud = InstanceType<typeof SparringHudStore>;
type Fam = 'plo4' | 'plo5' | 'nlh';

const [TYPE, RUN, PLAYERS_S, OUT] = process.argv.slice(2) as [string, string, string, string];
const PLAYERS = +PLAYERS_S;
const HANDS = +(process.env.HANDS ?? 200);
const STINT = 5;
const WARMUP = +(process.env.WARMUP ?? 1000);
const CONTROL = +(process.env.CONTROL ?? 199);
const BB = 2;
const STACK = 100;
const HY = HORSE_HYBRID_PROFILES.cash;
const base = process.env.OPTS_FILE
  ? JSON.parse(readFileSync(process.env.OPTS_FILE, 'utf8')).opts
  : {};
const onOpts = { ...base, opponentRecordIsOnePerPlayer: true };
const MOVER = 'league-human-1';
const uidOf = (i: number) => (i === 0 ? MOVER : `league-${i + 1}`);

// ---- the movers (deterministic per spot: no strategy-stream draw, the same in every world) ----
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
function unit(s: Spot, salt: number): number {
  let h = (2166136261 ^ salt) >>> 0;
  const mix = (x: number) => {
    h ^= x;
    h = Math.imul(h, 16777619) >>> 0;
  };
  for (const c of [...s.cards, ...s.board]) mix(c.rank.charCodeAt(0) * 31 + c.suit.charCodeAt(0));
  mix(s.history.length);
  mix(s.stage.length);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}
/** share of 120 random holdings that beat his hand now (0 = the nuts) */
function beaten(s: Spot): number {
  let rs = Math.floor(unit(s, 7) * 4294967296) >>> 0 || 1;
  const rnd = () => (rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296;
  const known = new Set([...s.cards, ...s.board].map((c) => c.rank + c.suit));
  const deck: Card[] = [];
  for (const su of SUITS)
    for (const r of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'])
      if (!known.has(r + su)) deck.push({ rank: r, suit: su } as Card);
  const omaha = s.variant !== 'nlh';
  const score = (h: Card[]) =>
    omaha
      ? scoreOmahaHiPartial(h, s.board)
      : scoreHoldem([...h, ...s.board], h.length + s.board.length, false);
  const mine = score(s.cards);
  let beat = 0;
  for (let i = 0; i < 120; i++) {
    const d = [...deck];
    const h: Card[] = [];
    for (let j = 0; j < s.cards.length; j++) h.push(d.splice(Math.floor(rnd() * d.length), 1)[0]!);
    if (score(h) > mine) beat++;
  }
  return beat / 120;
}
const raised = (s: Spot) => H.streetRaises(s) > 0;
const open = (s: Spot) => H.wager(s, s.bigBlind * 3.5);
function maniac(s: Spot) {
  const u = unit(s, 11);
  if (s.stage === 'preflop') {
    if (!raised(s)) return u < 0.5 ? open(s) : H.call(s);
    return u < 0.4 ? H.potWager(s, 1) : H.call(s);
  }
  if (s.toCall <= 0) return u < 0.8 ? H.potWager(s, 0.75) : H.check(s);
  return u < 0.4 ? H.potWager(s, 1) : H.call(s);
}
function honest(s: Spot) {
  if (s.stage === 'preflop') {
    const p = humanCalibratedPreflopPercentile(s.cards, s.variant);
    if (!raised(s)) return p >= 0.8 ? open(s) : H.check(s);
    return p >= 0.95 ? H.potWager(s, 1) : p >= 0.8 ? H.call(s) : H.check(s);
  }
  const b = beaten(s);
  if (s.toCall <= 0) return b < 0.2 ? H.potWager(s, 0.66) : H.check(s);
  return b < 0.05 ? H.potWager(s, 1) : b < 0.4 ? H.call(s) : H.check(s);
}
/** pure bluff (SJ6e): wagers only air, never value; calls with strength, never raises it */
function bluff(s: Spot) {
  if (s.stage === 'preflop') {
    const p = humanCalibratedPreflopPercentile(s.cards, s.variant);
    if (!raised(s)) return p >= 0.6 ? open(s) : H.check(s);
    return p >= 0.75 ? H.call(s) : H.check(s);
  }
  const b = beaten(s);
  if (s.toCall <= 0) return b > 0.7 ? H.potWager(s, 1) : H.check(s);
  if (b > 0.85 && unit(s, 13) < 0.5) return H.potWager(s, 1);
  return b < 0.3 ? H.call(s) : H.check(s);
}
const POLICY = { maniac, honest, bluff }[TYPE];
if (!POLICY) throw new Error(`type ${TYPE}`);

// ---- contexts ----
interface Ctx {
  variant: Fam;
  seats: number;
  speed: 'table' | 'lightning';
}
const ck = (c: Ctx) => `${c.variant}.${c.seats}.${c.speed}`;
const C = (variant: Fam, seats: number, speed: 'table' | 'lightning'): Ctx => ({
  variant,
  seats,
  speed,
});
const HOME: Fam = RUN === 'cross' ? 'plo4' : (RUN as Fam);
const homeCtx = C(HOME, 6, 'table');
const SCHEDULE: Ctx[] =
  RUN === 'cross'
    ? [C('plo5', 6, 'table'), C('plo4', 6, 'table')]
    : [
        C(HOME, 6, 'table'),
        C(HOME, 6, 'table'),
        C(HOME, 4, 'table'),
        C(HOME, 2, 'table'),
        C(HOME, 6, 'lightning'),
        C(HOME, 4, 'lightning'),
        C(HOME, 2, 'lightning'),
        C(HOME, 4, 'table'),
      ];
const moveOf = (a: Ctx, b: Ctx) =>
  a.variant !== b.variant
    ? 'game'
    : a.speed !== b.speed
      ? 'lightning'
      : a.seats !== b.seats
        ? b.seats === 2
          ? 'hu'
          : 'size'
        : 'same';

// ---- one arm's state ----
class Arm {
  table: World = new GradeWorld('t');
  lightning: World = new GradeWorld('l');
  rec = new Map<string, unknown[]>();
  book = F.newGradeRecordBook();
  hud: Record<Fam, Hud> = {
    plo4: new SparringHudStore('plo4'),
    plo5: new SparringHudStore('plo5'),
    nlh: new SparringHudStore('nlh'),
  };
  clock = 0;
  clone(): Arm {
    const a = new Arm();
    a.table = this.table.clone('t');
    a.lightning = this.lightning.clone('l');
    a.rec = structuredClone(this.rec);
    a.book = F.cloneGradeRecordBook(this.book);
    for (const f of ['plo4', 'plo5', 'nlh'] as Fam[])
      a.hud[f] = new SparringHudStore(f, {}, this.hud[f].exportProfiles());
    a.clock = this.clock;
    return a;
  }
  world(c: Ctx): World {
    return c.speed === 'lightning' ? this.lightning : this.table;
  }
}

// ---- capture of what the Horses read of him and what they did, per node ----
let cap: { node: string; reads: Map<string, unknown>; acts: Map<string, string> } | null = null;
const origRead = HorseMind.opponentRead.bind(HorseMind);
(HorseMind as unknown as { opponentRead: typeof HorseMind.opponentRead }).opponentRead = (
  u: string
) => {
  const r = origRead(u);
  if (cap && u === MOVER && !cap.reads.has(cap.node)) {
    const st: Record<string, [number, number]> = {};
    if (r) for (const [k, v] of Object.entries(r.stats)) st[k] = [v.mean, v.n];
    cap.reads.set(cap.node, r ? { p: r.presumed === true, st } : null);
  }
  return r;
};

/** Play one hand; returns the Horses' net vs him in bb (-his net). */
function play(
  w: World,
  arm: {
    rec: Map<string, unknown[]>;
    book: ReturnType<typeof F.newGradeRecordBook>;
    hud: Record<Fam, Hud>;
    clock: number;
  },
  on: boolean,
  c: Ctx,
  handSeed: number,
  dealer: number,
  learn: boolean,
  capture: boolean
): { net: number; reads?: Map<string, unknown>; acts?: Map<string, string> } {
  w.rec = arm.rec as never;
  w.enter();
  const users = Array.from({ length: c.seats }, (_, i) => uidOf(i));
  const recObs = F.gradeRecordObserver({
    book: arm.book,
    table: { variant: c.variant, seats: c.seats, mode: 'cash', speed: c.speed },
    install: on,
    learn,
    handId: `h${handSeed.toString(16)}-${arm.clock}`,
    at: 1.7e12 + arm.clock * 30_000,
    uidOf,
    isScripted: (i) => i === 0,
  });
  const hud = arm.hud[c.variant];
  const line: Array<{ seatIdx: number; stage: never; action: string; amount: number }> = [];
  let sig = '';
  const local = (cap = capture ? { node: '', reads: new Map(), acts: new Map() } : null);
  const hudObs = {
    beforeDecision: (e: { seatIdx: number; stage: string }) => {
      if (local) local.node = `${e.seatIdx}|${sig}`;
      if (e.seatIdx === 0) clearDecisionHud();
      else hud.install(users, e.seatIdx, e.stage as never, arm.clock);
    },
    onAction: (e: { seatIdx: number; stage: string; action: string; amount: number }) => {
      line.push({
        seatIdx: e.seatIdx,
        stage: e.stage as never,
        action: e.action,
        amount: e.amount,
      });
      if (local && e.seatIdx !== 0) local.acts.set(`${e.seatIdx}|${sig}`, e.action);
      sig += `${e.seatIdx}${e.action[0]}${Math.round(e.amount)};`;
    },
    onEnd: (e: {
      board: Card[];
      shown: Array<{ seatIdx: number; handName: string }>;
      winnings: number[];
    }) => {
      clearDecisionHud();
      if (!learn) return;
      hud.learn({
        pair: arm.clock,
        deal: 'a',
        seed: handSeed,
        variant: c.variant,
        bigBlind: BB,
        smallBlind: BB / 2,
        ante: 0,
        buttonSeat: dealer,
        users,
        stack: STACK * BB,
        actions: line,
        board: sparringBoardKeys(e.board),
        shown: e.shown,
        winnings: e.winnings,
      });
    },
  };
  const obs = F.bothObservers(
    F.bothObservers(
      w.observer(c.variant, (i) => i === 0),
      recObs
    ),
    hudObs as never
  );
  const opts = on ? onOpts : base;
  const mood = L.dealMoodClockMs(handSeed);
  const net = L.playHand(
    handSeed,
    dealer,
    () => ({ ...opts, decisionTimeMs: mood }),
    { illegal: 0, truncated: 0 },
    w.sb,
    c.variant,
    c.seats,
    STACK,
    { gameMode: 'cash', format: 'cash', ante: 0 },
    () => ({ ...HY.mods }),
    {
      population: exploiterPopulation(c.variant === 'nlh' ? 'nlh' : (c.variant as never)),
      isHuman: (i) => i === 0,
      seatPolicyOf: (i) => (i === 0 ? POLICY : undefined),
    },
    () => HY.style,
    true,
    obs,
    L.leaguePairHandClock(arm.clock, handSeed)
  );
  cap = null;
  clearDecisionRecord();
  if (learn) arm.clock++;
  return { net: -net[0]! / BB, reads: local?.reads, acts: local?.acts };
}

/** read equality on matched nodes: every statistic within 0.1 posterior sd of the control's (sd from its mean, n) */
function compareReads(stint: Map<string, unknown>, ctrl: Map<string, unknown>) {
  let nodes = 0,
    ok = 0,
    presumed = 0,
    nul = 0,
    worst = 0;
  for (const [node, cr] of ctrl) {
    if (!stint.has(node)) continue;
    nodes++;
    const sr = stint.get(node) as { p: boolean; st: Record<string, [number, number]> } | null;
    const c = cr as { p: boolean; st: Record<string, [number, number]> } | null;
    if (sr === null) nul++;
    if (sr?.p) presumed++;
    let good = (sr === null) === (c === null) && (sr?.p ?? false) === (c?.p ?? false);
    if (good && sr && c)
      for (const [k, [m, n]] of Object.entries(c.st)) {
        const s = sr.st[k];
        if (!s) {
          good = false;
          continue;
        }
        const sd = Math.sqrt(Math.max(1e-9, m * (1 - m)) / (n + 1));
        const z = Math.abs(s[0] - m) / sd;
        worst = Math.max(worst, z);
        if (z > 0.1) good = false;
      }
    if (good) ok++;
  }
  return { nodes, ok, presumed, nul, worst: +worst.toFixed(4) };
}
function compareActs(stint: Map<string, string>, ctrl: Map<string, string>) {
  let paired = 0,
    same = 0;
  for (const [k, a] of ctrl)
    if (stint.has(k)) {
      paired++;
      if (stint.get(k) === a) same++;
    }
  return { paired, same };
}

// ---- warm-up, controls, journeys ----
const seedOf = (node: string, idx: number) => harnessStreamSeed(`sj6|${TYPE}|${RUN}|${node}`, idx);
const done = new Set<string>();
if (existsSync(OUT))
  for (const l of readFileSync(OUT, 'utf8').split('\n'))
    if (l.trim()) {
      const j = JSON.parse(l);
      if (j.kind === 'player') done.add(`${j.arm}|${j.p}`);
    }
const t0 = Date.now();
const warm = new Arm();
for (let i = 0; i < WARMUP; i++)
  play(warm.world(homeCtx), warm, false, homeCtx, seedOf(`w${i}`, 9000), (i % 6) + 1, true, false);
console.error(`warm-up ${WARMUP} hands ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const ctxs = [...new Map(SCHEDULE.map((c) => [ck(c), c])).values()];
for (const armName of ['on', 'off'] as const) {
  const on = armName === 'on';
  const controls = new Map<string, World>();
  for (const c of ctxs) {
    const a = warm.clone();
    const w = a.world(c);
    const chips: number[] = [];
    for (let i = 0; i < CONTROL; i++)
      chips.push(
        play(w, a, on, c, seedOf(`c${ck(c)}|${i}`, 9000), (i % c.seats) + 1, true, false).net
      );
    controls.set(ck(c), w);
    appendFileSync(
      OUT,
      JSON.stringify({ kind: 'control', arm: armName, ctx: ck(c), chips6: chips.slice(5) }) + '\n'
    );
  }
  console.error(`${armName} controls ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  for (let p = 1; p <= PLAYERS; p++) {
    if (done.has(`${armName}|${p}`)) continue;
    const idx = 9000 + p;
    const a = warm.clone();
    const stints: unknown[] = [];
    let prev = homeCtx;
    for (let k = 0; k < HANDS / STINT; k++) {
      const c = SCHEDULE[k % SCHEDULE.length]!;
      const chips: number[] = [];
      let read = null,
        acts = null;
      for (let h = 0; h < STINT; h++) {
        const hs = seedOf(`${k}|${h}`, idx);
        const dealer = ((k * STINT + h) % c.seats) + 1;
        if (h === 0) {
          const cw = controls.get(ck(c))!.clone('c');
          const ctrlState = {
            rec: structuredClone(a.rec),
            book: a.book,
            hud: a.hud,
            clock: a.clock,
          };
          const cr = play(cw, ctrlState, on, c, hs, dealer, false, true);
          const sr = play(a.world(c), a, on, c, hs, dealer, true, true);
          read = compareReads(sr.reads!, cr.reads!);
          acts = compareActs(sr.acts!, cr.acts!);
          chips.push(sr.net);
        } else chips.push(play(a.world(c), a, on, c, hs, dealer, true, false).net);
      }
      stints.push({ k, ctx: ck(c), move: moveOf(prev, c), read, acts, chips });
      prev = c;
    }
    appendFileSync(OUT, JSON.stringify({ kind: 'player', arm: armName, p, stints }) + '\n');
    console.error(`${armName} player ${p} ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
}
console.error('DONE');
// engine modules keep timers alive; the run is complete and its file is written
process.exit(0);
