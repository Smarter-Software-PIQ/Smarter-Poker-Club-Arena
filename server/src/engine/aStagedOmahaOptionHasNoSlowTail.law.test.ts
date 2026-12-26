/**
 * LAW: EVERY STAGED OMAHA OPTION IS TIMED NODE BY NODE ON REAL WORST-CASE NODES, WITH A TAIL BAR AND AN ALLOCATION BAR
 * (PLO-OWNER lead-13 lane cost, 2026-12-02; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md "a mean-ratio cost law hides
 * a rare slow node").
 *
 * WHY. omahaBarrelPlanRollIsPriced re-decided live in 74.17 and 107.96 ms (2 of 2,119) and
 * omahaHiddenBetsArePricedAsGiveUps in 127.32 and 56.34 ms (2 of 12,298), while their cost laws read a whole-fixture
 * quotient of 1.0-1.9. Timed per node on 11,282 real heads-up flop/turn nodes the options added nothing to the tail
 * (barrel plan PLO5 p99.9 19.6 ms on vs 20.6 off, cold; the readings were major garbage collections inside the
 * re-decision), but a whole-fixture quotient could not have shown a slow node had there been one, and could not have
 * told one from a collection. This law can: every option in OPTION_SHADOW_STAGE that is re-decided in PLO4/PLO5 after
 * the flop (the ones a watch-only read and an ON switch reach), its companions on as the stage passes them, on the
 * node set HorseOptionTailCost.states.ndjson.gz (180 real PLO4/PLO5 cash decisions: the slowest heads-up flop and
 * turn nodes with nothing to call and facing a turn bet of the cold timing, the barrel plan injected on turn nodes,
 * hash-sampled controls of each class, multiway flop/turn and river nodes; public state and the Horse's own cards
 * only), measured per node in the live order (off then on, paired), five rounds, thread CPU less the major
 * collection, bytes allocated; every figure is read from each node's fastest reading over the five rounds
 * (src/testing/tailCost.ts, perNodeMin, 2026-12-11: the machine can only slow a reading, a slow path slows every one; the
 * per-node median of 2026-12-10 still read "tail 2.01 > 2" on main's exact-engine qualification for an option measured
 * at 1.23-1.42 on x86). Bars (quotients, never milliseconds): TAIL tail mean on/off <= 2, MAX max on/off <= 3,
 * ALLOC mean bytes on/off <= 1.5, ALLOC TAIL tail mean of bytes on/off <= 2 (a burst on a few nodes hides in a mean:
 * the first source mutation, 12 MB allocated at each barrel-plan yield, read 1.36 on the mean). Measured on the Mac 2026-12-02 (cold, 11,282 nodes): barrel plan alloc 0.96-1.00,
 * E 1.07-1.13. MUTATION-CHECKED below: a slow path on 1% of nodes and an allocating loop each break it.
 * A new staged Omaha option is covered by being staged; nothing to register.
 *
 * HOLD'EM (2026-12-02, lead-13): every hold'em staged option (holdemStage entries, cash, Lightning and tournament,
 * every street they are staged on) under the same bars on HorseHoldemTailCost.states.ndjson.gz: every Horse decision
 * in the hands of the repository's hold'em fixtures (297 decisions, preflop to river, 20 of them tournament; public
 * state and the Horse's own cards only).
 *
 * SEVERAL FILES (2026-12-25): the options are dealt to TAIL_PARTS files (this one is part 1) so shards can share the
 * work; the nodes, bars and known-slow list are in aStagedOmahaOptionHasNoSlowTail.test-support.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OPTION_SHADOW_STAGE } from './HorseOptionShadowStage.js';
import {
  BARS,
  decide,
  HOLDEM_NODES,
  HOLDEM_STAGED,
  KNOWN_SLOW_TAIL,
  KNOWN_SLOW_TAIL_MAX,
  NODES,
  STAGED,
  TAIL_PARTS,
  tailCases,
  tailPart,
} from './aStagedOmahaOptionHasNoSlowTail.test-support.js';
import { measureTailCost, tailCostGaps } from '../testing/tailCost.js';
import { timingMeasurement } from '../testing/timingLaws.js';

describe('LAW: every staged Omaha option has no slow tail and no allocation burst on real worst-case nodes', () => {
  it('the node set holds every class it is meant to', () => {
    expect(NODES.length).toBeGreaterThanOrEqual(150);
    for (const tag of [
      'worst_bp_flop',
      'worst_bp_turn',
      'worst_e',
      'hu_e',
      'mw_turn',
      'hu_river',
      'mw_river',
    ])
      expect(
        NODES.some((n) => n.tag === tag),
        tag
      ).toBe(true);
    expect(NODES.some((n) => n.plan === true)).toBe(true);
    expect(NODES.some((n) => n.gv === 'plo4') && NODES.some((n) => n.gv === 'plo5')).toBe(true);
  });

  it('it covers the two options whose live re-decisions were slow, and every staged postflop Omaha option', () => {
    const names = STAGED.map((s) => s.name);
    expect(names).toContain('omahaBarrelPlanRollIsPriced');
    expect(names).toContain('omahaHiddenBetsArePricedAsGiveUps');
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  it('the known-slow list only names staged options and only shrinks', () => {
    const names = new Set([...STAGED, ...HOLDEM_STAGED].map((x) => x.name));
    for (const n of Object.keys(KNOWN_SLOW_TAIL)) expect(names.has(n), n).toBe(true);
    expect(Object.keys(KNOWN_SLOW_TAIL).length).toBeLessThanOrEqual(KNOWN_SLOW_TAIL_MAX);
  });

  it('every staged option is timed in exactly one part, and every part has its file', () => {
    for (const options of [STAGED, HOLDEM_STAGED]) {
      const dealt = Array.from({ length: TAIL_PARTS }, (_, i) => tailPart(options, i + 1)).flat();
      expect(dealt.map((o) => o.name).sort()).toEqual(options.map((o) => o.name).sort());
    }
    const files = readdirSync(__dirname).filter((f) =>
      /^aStagedOmahaOptionHasNoSlowTail(?:Part\d+)?\.law\.test\.ts$/.test(f)
    );
    const named = files.map((f) => Number(/Part(\d+)/.exec(f)?.[1] ?? 1)).sort((a, b) => a - b);
    expect(named).toEqual(Array.from({ length: TAIL_PARTS }, (_, i) => i + 1));
    for (const file of files) {
      const part = Number(/Part(\d+)/.exec(file)?.[1] ?? 1);
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).toContain(`tailCases(${part}, STAGED, NODES,`);
      expect(source, file).toContain(`tailCases(${part}, HOLDEM_STAGED, HOLDEM_NODES,`);
      expect(source.match(/^ {2}tailCases\(/gm), file).toHaveLength(2);
      expect(timingMeasurement(source), `${file} runs alone`).not.toBeNull();
    }
  });

  // MUTATION CHECK: the bars break on a slow path at 1% of the nodes and on an allocating loop (the two ways an option
  // can hurt the tail); the base is a real option's own measurement
  it('mutation: a slow path on 2 of 60 nodes, or an allocating loop, breaks the bars', () => {
    const base = { omahaNoDrawRaiseOutOfPosition: true };
    const sub = NODES.slice(0, 60);
    // a busy loop on this thread for `ms` of wall time (all of it on the thread's own CPU)
    const spin = (ms: number) => {
      const t = performance.now();
      while (performance.now() - t < ms) {
        /* computing */
      }
    };
    const sink: unknown[][] = [];
    const clean = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => decide(n, base)
    );
    expect(tailCostGaps(clean, BARS).gaps).toEqual([]);
    const offMax = Math.max(...clean.off.map((s) => s.ms));
    const slow = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        if (n === sub[7] || n === sub[29]) spin(offMax * 6);
        return r;
      }
    );
    expect(tailCostGaps(slow, BARS).gaps.join(' ')).toMatch(/max|tail/);
    // a real 3x slowdown on every node (the decide done three times) breaks the tail bar by its full size
    // (2026-12-10: the per-node median that keeps runner noise out must not keep a real regression out)
    const triple = tailCostGaps(
      measureTailCost(
        sub,
        (n) => decide(n, base),
        (n) => {
          decide(n, base);
          decide(n, base);
          return decide(n, base);
        }
      ),
      BARS
    );
    expect(triple.gaps.join(' ')).toMatch(/tail/);
    expect(triple.tail).toBeGreaterThan(2.4);
    const offBytes = clean.off.reduce((a, s) => a + s.bytes, 0) / clean.off.length;
    const alloc = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        const junk: unknown[] = [];
        for (let i = 0; i < offBytes / 16; i++) junk.push({ i });
        sink[0] = junk;
        return r;
      }
    );
    expect(tailCostGaps(alloc, BARS).gaps.join(' ')).toMatch(/allocation/);
    // and a burst on one node in sixty breaks the allocation tail though the mean holds
    const burst = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        if (n === sub[11] || n === sub[23] || n === sub[41]) {
          const junk: unknown[] = [];
          for (let i = 0; i < offBytes / 8; i++) junk.push({ i });
          sink[0] = junk;
        }
        return r;
      }
    );
    expect(tailCostGaps(burst, BARS).gaps.join(' ')).toMatch(/allocation tail/);
  }, 300_000);

  tailCases(1, STAGED, NODES, 'nodes', (off, on) => measureTailCost(NODES, off, on));
});

describe("LAW: every staged hold'em option has no slow tail and no allocation burst on real nodes", () => {
  it("the hold'em node set holds every street, cash and tournament", () => {
    expect(HOLDEM_NODES.length).toBeGreaterThanOrEqual(250);
    for (const tag of ['cash_preflop', 'cash_flop', 'cash_turn', 'cash_river', 'tournament_river'])
      expect(
        HOLDEM_NODES.some((n) => n.tag === tag),
        tag
      ).toBe(true);
    expect(HOLDEM_STAGED.length).toBeGreaterThanOrEqual(10);
    // every entry staged in a hold'em game is timed on the hold'em nodes, mixed (Omaha + hold'em) entries included
    const holdemNamed = Object.entries(OPTION_SHADOW_STAGE)
      .filter(([, e]) => e.games.some((g) => typeof g === 'string' && g.startsWith('nlh')))
      .map(([name]) => name);
    expect(holdemNamed).toContain('horseEstimatesAreSeededPerNode');
    for (const name of holdemNamed)
      expect(
        HOLDEM_STAGED.some((s) => s.name === name),
        name
      ).toBe(true);
  });
  tailCases(1, HOLDEM_STAGED, HOLDEM_NODES, "hold'em nodes", (off, on) =>
    measureTailCost(HOLDEM_NODES, off, on)
  );
});
