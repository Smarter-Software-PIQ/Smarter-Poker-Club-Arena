/**
 * LAW: A RIVER FOLD TO A RAISE OF THE HORSE'S OWN SMALL BET READS THE RAISER'S RAISE RATE (PLO/NLH Strategy lane lead-25
 * worker leaks27 2026-12-23, omahaRiverBetRaiseReplyReadsRaiseRate, default OFF, read `=== true`).
 *
 * The river fold was decided by one stated non-value share for every raiser, or by a plan fixed at bet time; how often
 * THIS opponent raises small river bets was not an input (docs/horse-root-causes.d/
 * a-river-fold-to-a-raise-never-read-the-raisers-raise-rate.md). The laws, on real river hands through the engine's own
 * decide (fast and second look), with the decision HUD packet the main thread attaches:
 *  - every fold at the node asks for the raiser's record, the fold a refused raise becomes included: the step is the
 *    last answer of both decision routes;
 *  - a raiser far above the population rate turns folds into calls;
 *  - no packet, no population rate, no record of him, a record at the population rate, a rare raiser and a thin record
 *    all leave every decision exactly as with the option off (the option stands down, it does not guess);
 *  - evidence moves the share one way and without a cliff: more faced bets at the same rate never lose a call;
 *  - every change is a fold that becomes a call short of the whole stack; a bet of 40% of the pot or more, a whole-stack
 *    call, and every flop and turn decision are never touched; the Horse never bets less or checks more for it;
 *  - identity never enters: another id, or the raiser flagged a Horse or a person, decides the same;
 *  - off or explicitly false nothing changes and no receipt fires; game scope 5 leaves PLO4 as off.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flopCapDecide, flopCapKey } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadRaisedOwnBetNodes } from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import {
  OMAHA_RIVER_BET_RAISE_REPLY_K,
  omahaRiverBetRaiseReplyRule,
  omahaRiverBetRaiseReplyShare,
  omahaRiverBetRaiseReplySpotOf,
} from './HorseOmahaRiverBetRaiseReply.js';
import {
  loadRiverBetRaiseReplyNodes,
  type RiverBetRaiseReplyNode,
} from './HorseOmahaRiverBetRaiseReply.test-support.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'omahaRiverBetRaiseReplyReadsRaiseRate';
const ASKED = 'omaha_river_bet_raise_reply_record_asked';
const STAND_DOWN = 'omaha_river_bet_raise_reply_stand_down';
const FOLD = 'omaha_river_bet_raise_reply_fold';
const CALL = 'omaha_river_bet_raise_reply_call';
const RECEIPTS = [ASKED, STAND_DOWN, FOLD, CALL];
/** the population row production holds for the cell (opponent_hud_profiles '*', PLO5, Dec 23 2026) */
const POPULATION: Record<string, [number, number]> = { 'r.rBet.s': [0.08, 352.34] };
type Counts = Record<string, [number, number]>;
const cells = (faced: number, rate: number): Counts => ({
  'r.rBet.s': [faced, Math.round(faced * rate)],
  // the flop and turn cells too, so a flop or turn decision would be reached if the option looked at them
  'f.rBet.s': [faced, Math.round(faced * rate)],
  't.rBet.s': [faced, Math.round(faced * rate)],
});
const FREQUENT = cells(2000, 0.3);
const AT_POPULATION = cells(2000, 0.08);
const RARE = cells(2000, 0.02);
const THIN = cells(3, 0.34);

interface Node {
  gs: HorseGameStateV2;
  player: SeatPlayer;
  opts: Record<string, unknown>;
  raiserSeat: number;
}
const packetOf = (
  n: Node,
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
  n: Node,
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
const wholeStack = (n: Node) => n.player.stack <= (n.gs.toCall ?? 0) + 0.005;

describe('LAW: a river fold to a raise of the Horse own small bet reads the raiser raise rate', () => {
  const all = loadRiverBetRaiseReplyNodes();
  const inNode = (n: RiverBetRaiseReplyNode) =>
    omahaRiverBetRaiseReplySpotOf(n.player, n.gs) !== null && !wholeStack(n);
  const node = all.filter(inNode);
  const bigger = all.filter((n) => n.tag.includes('.bigger.'));
  const whole = all.filter((n) => n.tag.includes('.whole.'));
  const runs = Object.entries(LOOKS).flatMap(([look, extra]) =>
    node.map((n) => ({
      n,
      look,
      extra,
      off: decide(n, { ...extra }, packetOf(n, FREQUENT)),
      on: decide(n, { ...extra, [OPTION]: true }, packetOf(n, FREQUENT)),
    }))
  );
  const changed = (r: (typeof runs)[number]) =>
    flopCapKey(r.on.decision) !== flopCapKey(r.off.decision);

  it('the fixture holds real river nodes, bigger bets and whole-stack calls beside them, and no other seat cards', () => {
    expect(node.length).toBeGreaterThanOrEqual(60);
    expect(bigger.length).toBeGreaterThanOrEqual(10);
    expect(whole.length).toBeGreaterThanOrEqual(5);
    for (const n of bigger) expect(omahaRiverBetRaiseReplySpotOf(n.player, n.gs)).toBeNull();
    for (const n of all) {
      expect(n.gs.stage).toBe('river');
      for (const p of n.gs.players) if (p.seat !== n.player.seat) expect(p.cards).toBeUndefined();
      // no real id and no record count travels in the fixture
      for (const p of n.gs.players) expect(p.user_id).toBe(`seat-${p.seat}`);
      expect((n as unknown as { hud?: unknown }).hud).toBeUndefined();
    }
  });

  it('every fold at the node asks for the record', () => {
    const folds = runs.filter((r) => r.off.decision.action === 'fold');
    expect(folds.length).toBeGreaterThanOrEqual(40);
    for (const r of folds) {
      expect(r.on.fired.has(ASKED)).toBe(true);
      expect(r.on.fired.has(CALL) || r.on.fired.has(FOLD) || r.on.fired.has(STAND_DOWN)).toBe(true);
    }
  });

  it('a fold cannot leave without it: the step is the last answer of both decision routes', () => {
    // A plan stored at bet time lives in the deciding process from the bet to the reply, so a rebuilt decision cannot
    // replay it; what is pinned is the route. Outside the policy graph the last conversion is the refused-raise rule,
    // and this step follows it; inside the graph's node it follows the node's outermost fold -> call answer. Every
    // real fold of the fixture, a refused raise's fold included, is checked through decide above.
    const src = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    expect(
      src.match(
        /const refused = omahaTurnRiverRaiseNeedsNutsRule\(decision, player, gs, opts\);\s*const replied = omahaRiverBetRaiseReplyAfterRules\(refused, player, gs, opts\);/g
      )
    ).toHaveLength(1);
    expect(
      src.match(
        /const equityPriced = omahaRiverBetRaiseReplyAfterRules\(\s*equityOnly,\s*player,\s*gs,\s*opts\s*\)/g
      )
    ).toHaveLength(1);
    expect(
      src.match(/const equityOnly = omahaFacingBetIsPricedByEquityRule\(\s*ownersFinal,/g)
    ).toHaveLength(1);
    // each caller writes the per-hand receipt of the call, so the decision chain is read with this step in it
    expect(
      src.match(/noteDecisionRuleReceipt\(\s*'omaha_river_bet_raise_reply_call'/g)
    ).toHaveLength(2);
    const body = src.slice(src.indexOf('export function omahaRiverBetRaiseReplyAfterRules('));
    const fn = body.slice(0, body.indexOf('\nfunction ', 10));
    expect(fn).toMatch(/hudStat\(\s*raiserId,\s*game,\s*'r\.rBet\.s'/);
    expect(fn).toContain('omahaRiverBetRaiseReplyRule(');
    expect(fn).toContain('opts.omahaRiverBetRaiseReplyReadsRaiseRate !== true');
  });

  it('a raiser far above the population rate: folds become calls, in both looks', () => {
    for (const look of Object.keys(LOOKS)) {
      const c = runs.filter((r) => r.look === look && changed(r));
      console.info(
        `[river bet raise reply] ${look}: ${c.length} fold -> call of ${runs.filter((r) => r.look === look && r.off.decision.action === 'fold').length} folds`
      );
      expect(c.length).toBeGreaterThanOrEqual(5);
    }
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
      omahaRiverBetRaiseReplyShare({ n: faced, hits: faced * rate, prior: 0.08 }, 0.08)?.q ?? 0;
    expect(OMAHA_RIVER_BET_RAISE_REPLY_K).toBe(30);
    let last = 0;
    for (const faced of [2, 5, 10, 20, 50, 100, 200, 400, 800, 1600, 3200]) {
      const q = at(faced, 0.25);
      expect(q).toBeGreaterThanOrEqual(last);
      last = q;
    }
    // one raise in one faced bet is no read; the population rate is never above itself; a higher rate reads higher
    expect(at(1, 1)).toBeLessThan(0.2);
    expect(at(3200, 0.08)).toBe(0);
    expect(at(3200, 0.02)).toBe(0);
    expect(at(3200, 0.3)).toBeGreaterThan(at(3200, 0.2));
    // the share is the excess over the population rate: never above 1 - (1 - base) x population / rate
    expect(at(1e6, 0.16)).toBeLessThan(1 - (0.92 * 0.08) / 0.16 + 1e-6);
    for (const r of runs.filter((x) => x.look === 'fast')) {
      const a = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(300, 0.3)));
      const b = decide(r.n, { [OPTION]: true }, packetOf(r.n, cells(3000, 0.3)));
      if (a.decision.action === 'call' && r.off.decision.action === 'fold')
        expect(b.decision.action).toBe('call');
    }
  });

  it('what the record adds must carry the call: a fold the verdict would call at the population rate is not turned', () => {
    // the pure rule with a river verdict that already calls at the population rate and gains less than its margin at his
    const n = node.find((x) => omahaRiverBetRaiseReplySpotOf(x.player, x.gs) !== null)!;
    const cell = { n: 2000, hits: 600, prior: 0.08 };
    const verdictOf =
      (atPopulation: number, atHis: number) =>
      (_s: unknown, read: { pricedShare?: number | null }) => ({
        call: true,
        ev: (read.pricedShare ?? 0) > 0.1 ? atHis : atPopulation,
        margin: 5,
      });
    const run = (atPopulation: number, atHis: number) =>
      omahaRiverBetRaiseReplyRule({ action: 'fold', thinkTime: 0 } as never, n.player, n.gs, {
        record: () => cell,
        riverVerdict: verdictOf(atPopulation, atHis) as never,
      }).outcome;
    expect(run(20, 24)).toBe('fold');
    expect(run(20, 26)).toBe('call');
    expect(run(-30, 4)).toBe('fold');
    expect(run(-30, 6)).toBe('call');
    // and it never touches anything that is not a fold
    for (const action of ['call', 'check', 'raise', 'bet'])
      expect(
        omahaRiverBetRaiseReplyRule({ action, thinkTime: 0 } as never, n.player, n.gs, {
          record: () => cell,
          riverVerdict: verdictOf(-30, 100) as never,
        }).outcome
      ).toBe('outside');
  });

  it('a first wager of 40% of the pot or more and a whole-stack call are never touched, whatever the record', () => {
    for (const n of [...bigger, ...whole]) {
      const off = decide(n, {}, packetOf(n, FREQUENT));
      const on = decide(n, { [OPTION]: true }, packetOf(n, FREQUENT));
      expect(flopCapKey(on.decision)).toBe(flopCapKey(off.decision));
      for (const k of RECEIPTS) expect(on.fired.has(k)).toBe(false);
    }
  });

  it('the flop and the turn are never touched: real raised-own-bet decisions there decide as off and ask nothing', () => {
    const earlier = loadRaisedOwnBetNodes();
    expect(earlier.some((n) => n.gs.stage === 'flop')).toBe(true);
    expect(earlier.some((n) => n.gs.stage === 'turn')).toBe(true);
    for (const n of earlier) {
      const off = decide(n, {}, packetOf(n, FREQUENT));
      const on = decide(n, { [OPTION]: true }, packetOf(n, FREQUENT));
      expect(flopCapKey(on.decision)).toBe(flopCapKey(off.decision));
      for (const k of RECEIPTS) expect(on.fired.has(k)).toBe(false);
    }
  });

  it('identity never enters: another id, a Horse flag or a person flag on the raiser decide the same', () => {
    const turned = runs.filter(changed);
    expect(turned.length).toBeGreaterThanOrEqual(5);
    for (const r of turned) {
      for (const horse of [true, false]) {
        const gs = structuredClone(r.n.gs);
        const old = gs.players.find((p) => p.seat === r.n.raiserSeat)!.user_id;
        for (const p of gs.players)
          if (p.user_id === old) {
            p.user_id = 'someone-else';
            (p as { is_horse?: boolean }).is_horse = horse;
          }
        (gs as { humanUserIds?: string[] }).humanUserIds = horse ? [] : ['someone-else'];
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
      for (const x of [f, r.off]) for (const k of RECEIPTS) expect(x.fired.has(k)).toBe(false);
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
