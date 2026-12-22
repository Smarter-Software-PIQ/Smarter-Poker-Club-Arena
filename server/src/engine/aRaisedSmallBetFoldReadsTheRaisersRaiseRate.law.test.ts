/**
 * LAW: A FOLD TO A RAISE OF THE HORSE'S OWN SMALL BET READS THE RAISER'S RAISE RATE (PLO/NLH Strategy lane lead-24
 * worker raiseresp25 2026-12-22, omahaSmallBetRaiseReplyReadsRaiseRate, default OFF, read `=== true`).
 *
 * The fold was decided by a plan fixed at bet time and by a price with one stated row for every raiser; how often THIS
 * opponent raises small bets was not an input (docs/horse-root-causes.d/
 * a-bet-time-plan-folded-without-the-raisers-raise-rate.md). The laws, on real recorded decisions through the engine's
 * own decide (tables and Lightning, fast and second look), with the decision HUD packet the main thread attaches:
 *  - every fold at the node asks for the raiser's record; the bet-time plan's fold (v23_plan_fold) cannot reach the
 *    table without passing the step that asks (both rule chains are wrapped);
 *  - a raiser far above the population rate turns folds into calls on the flop and on the turn;
 *  - no packet, no population rate, no record of him, a record at the population rate, a rare raiser and a thin record
 *    all leave every decision exactly as with the option off (the option stands down, it does not guess);
 *  - evidence moves the price one way and without a cliff: more faced bets at the same rate never lose a call;
 *  - every change is a fold that becomes a call short of the whole stack; a bet of 40% of the pot or more is never touched;
 *  - identity never enters: another id, or the raiser flagged a Horse or a person, decides the same;
 *  - off or explicitly false nothing changes and no receipt fires; game scope 5 leaves PLO4 as off.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import {
  loadRaisedOwnBetNodes,
  type RaisedOwnBetNode,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { omahaRaisedOwnBetSpotOf } from './HorseOmahaRaisedOwnBetRecord.js';
import { omahaSmallBetRaiseReplyShare } from './HorseOmahaSmallBetRaiseReply.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'omahaSmallBetRaiseReplyReadsRaiseRate';
const ASKED = 'omaha_small_bet_raise_reply_record_asked';
const STAND_DOWN = 'omaha_small_bet_raise_reply_stand_down';
const FOLD = 'omaha_small_bet_raise_reply_fold';
const CALL = 'omaha_small_bet_raise_reply_call';
/** the population rows production holds for the two cells (opponent_hud_profiles '*', stake band 1/2, Dec 22 2026) */
const POPULATION: Record<string, [number, number]> = {
  'f.rBet.s': [0.12, 253.82],
  't.rBet.s': [0.108, 400],
};
type Counts = Record<string, [number, number]>;
const cells = (faced: number, rate: number): Counts => ({
  'f.rBet.s': [faced, Math.round(faced * rate)],
  't.rBet.s': [faced, Math.round(faced * rate)],
});
const FREQUENT = cells(2000, 0.3);
const AT_POPULATION: Counts = { 'f.rBet.s': [2000, 240], 't.rBet.s': [2000, 216] };
const RARE = cells(2000, 0.03);
const THIN = cells(6, 0.5);

const packetOf = (
  n: RaisedOwnBetNode,
  eff: Counts | null,
  pri: Record<string, [number, number]> = POPULATION,
  id?: string
) => {
  const raiser = n.gs.players.find((p) => p.seat === n.raiserSeat);
  return {
    v: HUD_PACKET_VERSION,
    family: (n.player.cards ?? []).length === 5 ? 'plo5' : 'plo4',
    pv: HUD_PROFILE_VERSION,
    pri,
    opp: eff ? { [id ?? raiser?.user_id ?? 'none']: { hands: 1, eff, rc: {} } } : {},
  };
};
const decide = (
  n: RaisedOwnBetNode,
  opts: Record<string, unknown>,
  packet: unknown,
  state: { gs: HorseGameStateV2; player: SeatPlayer } = n
) => {
  installDecisionHud(packet);
  try {
    return flopCapDecide(state.player, state.gs, { ...n.opts, ...opts }, 1, true);
  } finally {
    installDecisionHud(null);
  }
};
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;

describe('LAW: a fold to a raise of the Horse own small bet reads the raiser raise rate', () => {
  const all = loadRaisedOwnBetNodes();
  const small = all.filter((n) => omahaRaisedOwnBetSpotOf(n.player, n.gs)?.band === 's');
  const other = all.filter((n) => omahaRaisedOwnBetSpotOf(n.player, n.gs)?.band !== 's');
  const runs = Object.entries(LOOKS).flatMap(([look, extra]) =>
    small.map((n) => ({
      n,
      look,
      extra,
      off: decide(n, { ...extra }, packetOf(n, FREQUENT)),
      on: decide(n, { ...extra, [OPTION]: true }, packetOf(n, FREQUENT)),
    }))
  );
  const changed = (r: (typeof runs)[number]) =>
    flopCapKey(r.on.decision) !== flopCapKey(r.off.decision);

  it('the fixture holds real small-bet nodes on both streets, and bigger bets beside them', () => {
    expect(small.length).toBeGreaterThanOrEqual(20);
    expect(other.length).toBeGreaterThanOrEqual(10);
    expect(small.some((n) => n.gs.stage === 'flop')).toBe(true);
    expect(small.some((n) => n.gs.stage === 'turn')).toBe(true);
    for (const n of small)
      for (const p of n.gs.players) if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
  });

  it('every fold at the node asks for the record, the bet-time plan fold included', () => {
    const folds = runs.filter((r) => r.off.decision.action === 'fold');
    expect(folds.length).toBeGreaterThanOrEqual(10);
    for (const r of folds) {
      const wholeStack = r.n.player.stack <= (r.n.gs.toCall ?? 0) + 0.005;
      if (
        !wholeStack &&
        (r.on.fired.has(FOLD) || r.on.fired.has(CALL) || r.on.fired.has(STAND_DOWN))
      )
        expect(r.on.fired.has(ASKED)).toBe(true);
    }
  });

  it('the bet-time plan fold cannot leave without it: both rule chains that carry the brain decision are wrapped', () => {
    // A stored plan lives in the deciding process from the bet to the reply, so a single recorded decision cannot
    // replay v23_plan_fold; what is pinned is the route: the brain's decision (where the plan's fold is returned)
    // reaches the table only through these two chains, and each is enclosed by this option's step, which reads the
    // raiser's record of the small-bet cell from the decision HUD.
    const src = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    expect(src).toContain("noteFire('v23_plan_fold')");
    const inner = src.split('omahaRaisedOwnBetAfterRules(').length - 1;
    const wrapped = (
      src.match(/omahaSmallBetRaiseReplyAfterRules\(\s*omahaRaisedOwnBetAfterRules\(/g) ?? []
    ).length;
    // one definition of the inner step, and every use of it enclosed
    expect(inner).toBeGreaterThanOrEqual(3);
    expect(wrapped).toBe(inner - 1);
    const body = src.slice(src.indexOf('export function omahaSmallBetRaiseReplyAfterRules('));
    const end = body.indexOf('\nfunction ', 10);
    expect(body.slice(0, end)).toMatch(
      /hudStat\(\s*raiserId,\s*game,\s*`\$\{street === 'flop' \? 'f' : 't'\}\.rBet\.s`/
    );
    expect(body.slice(0, end)).toContain('omahaSmallBetRaiseReplyRule(');
  });

  it('a raiser far above the population rate: folds become calls on the flop and the turn, in both looks', () => {
    for (const look of Object.keys(LOOKS)) {
      const c = runs.filter((r) => r.look === look && changed(r));
      console.info(
        `[small bet raise reply] ${look}: ${c.length} fold -> call of ${runs.filter((r) => r.look === look && r.off.decision.action === 'fold').length} folds (flop ${c.filter((r) => r.n.gs.stage === 'flop').length}, turn ${c.filter((r) => r.n.gs.stage === 'turn').length})`
      );
      expect(c.length).toBeGreaterThanOrEqual(3);
    }
    expect(runs.some((r) => r.n.gs.stage === 'flop' && changed(r))).toBe(true);
    expect(runs.some((r) => r.n.gs.stage === 'turn' && changed(r))).toBe(true);
  });

  it('every change is a fold that becomes a call short of the whole stack, with its receipt', () => {
    for (const r of runs) {
      if (!changed(r)) {
        expect(r.on.fired.has(CALL)).toBe(false);
        continue;
      }
      expect(r.off.decision.action).toBe('fold');
      expect(r.on.decision.action).toBe('call');
      expect(r.n.player.stack).toBeGreaterThan((r.n.gs.toCall ?? 0) + 0.005);
      expect(r.on.fired.has(CALL)).toBe(true);
    }
  });

  it('it stands down, never guesses: no packet, no population rate, no record, a normal, rare or thin record = off', () => {
    for (const r of runs) {
      const cases: [string, unknown][] = [
        ['no packet', null],
        ['no population rate', packetOf(r.n, FREQUENT, {})],
        ['no record of him', packetOf(r.n, null)],
        ['at the population rate', packetOf(r.n, AT_POPULATION)],
        ['a rare raiser', packetOf(r.n, RARE)],
        ['a thin record', packetOf(r.n, THIN)],
      ];
      for (const [name, packet] of cases) {
        const off = decide(r.n, { ...r.extra }, packet);
        const on = decide(r.n, { ...r.extra, [OPTION]: true }, packet);
        expect(`${name}: ${flopCapKey(on.decision)}`).toBe(`${name}: ${flopCapKey(off.decision)}`);
        expect(on.fired.has(CALL) || on.fired.has(FOLD)).toBe(false);
      }
    }
  });

  it('no cliff: the share rises with the evidence and with the rate, and a call is never lost to more evidence', () => {
    const at = (faced: number, rate: number) =>
      omahaSmallBetRaiseReplyShare(
        {
          p: (faced * rate + 400 * 0.108) / (faced + 400),
          n: faced,
          k: 400,
          prior: 0.108,
        },
        0.15
      )?.q ?? 0;
    let last = 0;
    for (const faced of [5, 20, 50, 100, 200, 400, 800, 1600, 3200]) {
      const q = at(faced, 0.25);
      expect(q).toBeGreaterThanOrEqual(last);
      last = q;
    }
    expect(at(20, 0.25)).toBe(0);
    expect(at(3200, 0.25)).toBeGreaterThan(0.5);
    expect(at(3200, 0.108)).toBe(0);
    expect(at(3200, 0.3)).toBeGreaterThan(at(3200, 0.2));
    for (const r of runs.filter((x) => x.look === 'fast')) {
      const a = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(300, 0.3)));
      const b = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(3000, 0.3)));
      if (a.decision.action === 'call' && r.off.decision.action === 'fold')
        expect(b.decision.action).toBe('call');
    }
  });

  it('a first wager of 40% of the pot or more is never touched, whatever the record', () => {
    for (const n of other) {
      const off = decide(n, {}, packetOf(n, FREQUENT));
      const on = decide(n, { [OPTION]: true }, packetOf(n, FREQUENT));
      expect(flopCapKey(on.decision)).toBe(flopCapKey(off.decision));
      expect(on.fired.has(ASKED)).toBe(false);
    }
  });

  it('identity never enters: another id, a Horse flag or a person flag on the raiser decide the same', () => {
    for (const r of runs.filter(changed)) {
      for (const horse of [true, false]) {
        const gs = structuredClone(r.n.gs);
        const old = gs.players.find((p) => p.seat === r.n.raiserSeat)!.user_id;
        for (const p of gs.players)
          if (p.user_id === old) {
            p.user_id = 'someone-else';
            (p as { is_horse?: boolean }).is_horse = horse;
          }
        const d = decide(
          r.n,
          { ...r.extra, [OPTION]: true },
          packetOf(r.n, FREQUENT, POPULATION, 'someone-else'),
          { gs, player: r.n.player }
        );
        expect(flopCapKey(d.decision)).toBe(flopCapKey(r.on.decision));
      }
    }
  });

  it('off or explicitly false nothing changes and its receipts never fire; game scope 5 leaves PLO4 as off', () => {
    for (const r of runs) {
      const f = decide(r.n, { ...r.extra, [OPTION]: false }, packetOf(r.n, FREQUENT));
      expect(flopCapKey(f.decision)).toBe(flopCapKey(r.off.decision));
      for (const x of [f, r.off])
        for (const k of [ASKED, STAND_DOWN, FOLD, CALL]) expect(x.fired.has(k)).toBe(false);
      if ((r.n.player.cards ?? []).length === 4) {
        const d = decide(
          r.n,
          { ...r.extra, [OPTION]: true, omahaOptionGameScope: { [OPTION]: 5 } },
          packetOf(r.n, FREQUENT)
        );
        expect(flopCapKey(d.decision)).toBe(flopCapKey(r.off.decision));
      }
    }
  });
}, 900_000);
