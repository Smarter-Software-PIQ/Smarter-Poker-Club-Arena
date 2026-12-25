/**
 * BAR B2 of holdemFlopTurnCallReadsTheBettorChangeAware (lead-20 holdemreads20, 2026-12-13): the option against simulated
 * bettors, decided by the engine with the option off ("today") and on, valued exactly against the hand the bettor
 * actually holds. Written and frozen before any grade; run ONCE by job/grade.sh:
 *
 *   npx tsx scripts/holdem-change-aware-read-sim.ts --out <file.json> [--smoke]
 *
 * Bettors (each plays HANDS hands against one Horse, heads-up cash 1/2, 100 bb; about one flop or turn first bet into
 * the Horse every BET_EVERY hands; his public record (HUD lifetime and recency layers, the Horse's own decayed window)
 * is learned from every simulated hand before the next, exactly as the decision reads it):
 *   SWITCH  alternates BLUFF and VALUE blocks of BLOCK_HANDS hands (a style change inside a session);
 *   VALUE   bets only value (top fifth of the holdings on the board), shows strong, wagers the next street rarely;
 *   BLUFF   bets bottom-half holdings 70% of the time, shows weak, wagers the next street often.
 * A decision's value: the call = the Horse's equity against his actual holding (every river card on the turn; 36
 * fixed-stride runouts on the flop) x (pot + call) - call - the later-street cost (the option's measured share of
 * pot + call, scaled by THIS bettor's true next-street wager frequency over people's); a fold = 0. Both arms are valued
 * by the same rule. Deterministic: one fixed seed.
 */
import { writeFileSync } from 'node:fs';
import type { Card } from '../src/types.js';
import {
  seedFastRandom,
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldemPlus2Ids,
} from '../src/engine/HorseEval.js';
import { harnessStreamSeed } from '../src/engine/harnessStreamSeed.js';
import { HorseLogic } from '../src/engine/HorseLogic.js';
import { HorseMind } from '../src/engine/HorseMind.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from '../src/engine/opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from '../src/engine/opponentHud/OpponentHudProfile.js';
import {
  T0,
  changeAwareSpot,
  hudEntryOf,
  hudPacketOf,
  type RecordEvent,
} from '../src/engine/HorseHoldemChangeAwareRead.test-support.js';
import tables from '../src/engine/HorseHoldemChangeAwareReadTables.json' with { type: 'json' };

const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const SMOKE = args.includes('--smoke');
const HANDS = SMOKE ? 70 : 6000;
const BLOCK_HANDS = 300;
const BET_EVERY = 4;
const OPTION = 'holdemFlopTurnCallReadsTheBettorChangeAware';
const T = tables as unknown as {
  laterStreetCost: { flop: number; turn: number };
  freqPop: Record<string, number>;
};

type Style = {
  name: string;
  valueShare: number;
  bluffShare: number;
  strong: number;
  nextFreq: number;
  stabFreq: number;
};
const VALUE: Style = {
  name: 'value',
  valueShare: 1,
  bluffShare: 0,
  strong: 0.6,
  nextFreq: 0.2,
  stabFreq: 0.25,
};
const BLUFF: Style = {
  name: 'bluff',
  valueShare: 0.3,
  bluffShare: 0.7,
  strong: 0.05,
  nextFreq: 0.55,
  stabFreq: 0.6,
};
const BETTORS: Array<{ id: string; styleAt: (hand: number) => Style }> = [
  {
    id: '30000000-0000-4000-8000-00000switch1',
    styleAt: (h) => (Math.floor(h / BLOCK_HANDS) % 2 === 0 ? BLUFF : VALUE),
  },
  { id: '30000000-0000-4000-8000-0000000value1', styleAt: () => VALUE },
  { id: '30000000-0000-4000-8000-0000000bluff1', styleAt: () => BLUFF },
];

let seed = 20261213;
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
const RK = '23456789TJQKA';
const SU = 'cdhs';
const deck = () => {
  const d: string[] = [];
  for (const r of RK) for (const s of SU) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [d[i], d[j]] = [d[j]!, d[i]!];
  }
  return d;
};
const SUITS: Record<string, Card['suit']> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const card = (t: string): Card => ({ rank: t[0] as Card['rank'], suit: SUITS[t[1]!]! });
const id = (t: string) => holdemCardId(card(t));

/** His holding: value = a top-fifth holding on this board; bluff = a bottom-half one. */
function holdingFor(style: Style, board: string[], hero: string[]): [number, number] | null {
  const dead = new Set([...board, ...hero].map(id));
  const ids = board.map(id);
  const bits = packHoldemBoardBits(ids, ids.length);
  const hs: Array<[number, number, number]> = [];
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++)
      if (!dead.has(a) && !dead.has(b)) hs.push([a, b, scoreHoldemPlus2Ids(bits, a, b, false)]);
  hs.sort((x, y) => x[2] - y[2] || x[0] - y[0] || x[1] - y[1]);
  const n = hs.length;
  const value = rnd() < style.valueShare / (style.valueShare + style.bluffShare);
  const lo = value ? Math.floor(0.8 * n) : 0;
  const hi = value ? n : Math.floor(0.5 * n);
  const h = hs[lo + Math.floor(rnd() * (hi - lo))];
  return h ? [h[0], h[1]] : null;
}
function equity(hero: string[], board: string[], his: [number, number]): number {
  const dead = new Set([...hero, ...board].map(id).concat(his));
  const live: number[] = [];
  for (let c = 0; c < 52; c++) if (!dead.has(c)) live.push(c);
  const h0 = id(hero[0]!);
  const h1 = id(hero[1]!);
  const ids = new Uint8Array(5);
  board.forEach((b, i) => (ids[i] = id(b)));
  const runs: number[][] = [];
  if (board.length === 4) for (const c of live) runs.push([c]);
  else {
    const all: number[][] = [];
    for (let i = 0; i < live.length; i++)
      for (let j = i + 1; j < live.length; j++) all.push([live[i]!, live[j]!]);
    const step = all.length / 36;
    for (let k = 0; k < 36; k++) runs.push(all[Math.floor(k * step + step / 2)]!);
  }
  let w = 0;
  for (const r of runs) {
    r.forEach((c, i) => (ids[board.length + i] = c));
    const bits = packHoldemBoardBits(ids, 5);
    const a = scoreHoldemPlus2Ids(bits, h0, h1, false);
    const b = scoreHoldemPlus2Ids(bits, his[0], his[1], false);
    w += a > b ? 1 : a === b ? 0.5 : 0;
  }
  return w / runs.length;
}

const result: Record<string, unknown> = {};
for (const bettor of BETTORS) {
  HorseMind.reset();
  const events: Array<RecordEvent & { at: number }> = [];
  const rows: Array<{
    hand: number;
    style: string;
    street: string;
    off: string;
    on: string;
    vOff: number;
    vOn: number;
  }> = [];
  for (let hand = 0; hand < HANDS; hand++) {
    const style = bettor.styleAt(hand);
    const at = T0 - (HANDS - hand) * 120_000;
    // the hand's public record: he is checked to on the flop and the turn; he wagers at his style's frequency
    const stab = rnd() < style.stabFreq;
    const actions = [
      { userId: 'hero-ca', action: 'call', stage: 'preflop', amount: 2 },
      { userId: bettor.id, action: 'check', stage: 'preflop', amount: 0 },
      { userId: 'hero-ca', action: 'check', stage: 'flop', amount: 0 },
      { userId: bettor.id, action: stab ? 'bet' : 'check', stage: 'flop', amount: stab ? 2 : 0 },
      ...(stab ? [{ userId: 'hero-ca', action: 'fold', stage: 'flop', amount: 0 }] : []),
    ];
    HorseMind.observeHandComplete(
      `sim-${bettor.id}-${hand}`,
      actions as never,
      2,
      null,
      'holdem:hu' as never
    );
    events.push({ stat: 'f.stab.hu', hit: stab, ageDays: 0, at });
    events.push({ stat: 't.stab.hu', hit: rnd() < style.nextFreq, ageDays: 0, at });
    events.push({ stat: 'r.stab.hu', hit: rnd() < style.nextFreq, ageDays: 0, at });
    for (const st of ['f', 't'])
      for (const z of ['sm', 'bg'])
        if (rnd() < 0.15)
          events.push({ stat: `vs.${st}.stab.${z}`, hit: rnd() < style.strong, ageDays: 0, at });
    if (hand % BET_EVERY !== 0 || hand < 50) continue;
    // a decision: he bets the flop or the turn into the Horse
    const street = rnd() < 0.5 ? 'flop' : 'turn';
    const d = deck();
    const hero = d.slice(0, 2);
    const board = d.slice(2, street === 'flop' ? 5 : 6);
    const his = holdingFor(style, board, hero);
    if (!his) continue;
    const betFrac = [0.33, 0.66, 1.0][Math.floor(rnd() * 3)]!;
    const spot = changeAwareSpot({
      villainId: bettor.id,
      hole: hero.join(''),
      board: board.join(''),
      street,
      betFrac,
    });
    spot.gs.communityCards = board.map(card);
    const packetEvents = events.map((e) => ({
      stat: e.stat,
      hit: e.hit,
      ageDays: (T0 - e.at) / 86_400_000,
    }));
    installDecisionHud(
      hudPacketOf(HUD_PACKET_VERSION, HUD_PROFILE_VERSION, {
        [bettor.id]: hudEntryOf(packetEvents),
      })
    );
    const run = (on: boolean) => {
      seedFastRandom(harnessStreamSeed(`sim-${bettor.id}-${hand}`, 7));
      return HorseLogic.decide(
        structuredClone(spot.hero),
        structuredClone(spot.gs),
        'balanced',
        {},
        {
          mind: true,
          decisionTimeMs: T0,
          ...(on ? { [OPTION]: true } : {}),
        } as never
      ).action;
    };
    const off = run(false);
    const on = run(true);
    clearDecisionHud();
    const pot = Number(spot.gs.pot);
    const toCall = Number(spot.gs.currentBet);
    const winnable = pot;
    const eq = equity(hero, board, his);
    const pPop = street === 'flop' ? T.freqPop['t.stab.hu'] : T.freqPop['r.stab.hu'];
    const cost =
      (street === 'flop' ? T.laterStreetCost.flop : T.laterStreetCost.turn) *
      (style.nextFreq / pPop!) *
      (winnable + toCall);
    const vCall = eq * (winnable + toCall) - toCall - cost;
    const val = (a: string) => (a === 'call' ? vCall : a === 'fold' ? 0 : NaN);
    rows.push({ hand, style: style.name, street, off, on, vOff: val(off), vOn: val(on) });
  }
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const stat = (rs: typeof rows) => {
    const d = rs
      .filter((r) => Number.isFinite(r.vOff) && Number.isFinite(r.vOn))
      .map((r) => r.vOn - r.vOff);
    const n = d.length;
    const m = n ? sum(d) / n : 0;
    const se = n > 1 ? Math.sqrt(sum(d.map((x) => (x - m) ** 2)) / (n - 1) / n) : 0;
    return {
      n,
      changed: rs.filter((r) => r.on !== r.off).length,
      meanDiffChips: m,
      se,
      totalDiffChips: sum(d),
    };
  };
  result[bettor.id] = {
    all: stat(rows),
    bluffPhase: stat(rows.filter((r) => r.style === 'bluff')),
    valuePhase: stat(rows.filter((r) => r.style === 'value')),
  };
}
writeFileSync(
  out,
  JSON.stringify({ option: OPTION, hands: HANDS, blockHands: BLOCK_HANDS, result }, null, 1)
);
console.log(SMOKE ? 'smoke run done (no numbers are read from a smoke run)' : 'B2 simulation done');
