/**
 * LAW: THE RIVER NO-BLOCKER-BET RULE NEVER KEYS ON WHETHER THE OPPONENT IS A PERSON OR A HORSE (2026-12-25, PLO lane
 * worker sweepB; owner rule of 2026-10-27: one policy for every opponent).
 *
 * WHAT BROKE. horseRiverNoBlockerBet (default OFF, never switched on) prices a heads-up PLO4 / PLO5 river blocker bet on the
 * card-impact model with a measured response curve. Until this date it chose that curve by the opponent seat's `is_horse`
 * flag (HorseRiverNoBlockerBet.ts passed `scope.opponent.is_horse === true` to omahaSmallBetCurve), so the same hand on the
 * same board at the same price was checked against a person and bet against a Horse, or the other way round. The identity
 * law (anOmahaRuleNeverKeysOnPersonVsHorse) scans `HorseOmaha*.ts` only and this file is named HorseRiver*, so nothing saw
 * it; the option's own file said "the measured response of his kind". Found while its grade was prepared (sweep41 COMMON
 * BARS S6: no input that says who is a person). Root cause:
 * docs/horse-root-causes.d/the-river-no-blocker-bet-chose-its-price-by-who-is-a-person.md
 *
 * WHAT THIS LAW HOLDS.
 *  1. On real recorded PLO5 river spots, at every blocker size, the verdict (action, amount, both expected values) is the
 *     same object whether the one opponent is marked a person or a Horse, and some of those verdicts are priced (so the
 *     comparison is not empty). On the code before this date 1 fails.
 *  2. The module's code (comments and strings removed) reads no `is_horse`, no `humanUserIds`, no `omahaOpponentKindOf`.
 *  3. THE CLASS, not the instance: every engine file that prices on the small-bet response curve or the card-impact model
 *     and is NOT named HorseOmaha* (the files the identity law does not scan) reads none of the three either.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HorseMind } from './HorseMind.js';
import { omahaCardImpactResetCache } from './HorseOmahaCardImpact.js';
import { riverNoBlockerBetVerdict } from './HorseRiverNoBlockerBet.js';
import { stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import type { Card, CardRank, CardSuit, HorseDecision } from '../types.js';
import ACES from './horseComplaints/plo5-aces-up-leads-the-board-pairing-river-into-a-two-street-caller.fixture.json';
import STRAIGHT from './horseComplaints/plo5-straight-barrels-the-board-pairing-turn-then-folds-the-river.fixture.json';

const ENGINE_DIR = __dirname;
const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]!]! }));
const HERO = 5;
type Node = ReturnType<typeof stateAt>;
const node =
  (fx: unknown, ord: number, edit: { hole?: string; board?: string } = {}) =>
  (): Node => {
    const f = JSON.parse(JSON.stringify(fx)) as ComplaintFixture;
    if (edit.hole) f.hole[String(HERO)] = cards(edit.hole);
    const n = f.actions.find((a) => a.ord === ord)!;
    if (edit.board) n.publicNode!.boards = [edit.board];
    return stateAt(f, n);
  };
const RIVERS = [
  node(ACES, 18),
  node(STRAIGHT, 18),
  node(ACES, 18, { hole: 'TsTdAcKd6c', board: 'Th9h4c2s3s' }),
  node(ACES, 18, { hole: 'TsTdAcKd6c', board: 'Th9h4c2s8h' }),
  node(ACES, 18, { hole: 'QsJd2c3c4d', board: 'AhKdTc7s5h' }),
  node(ACES, 18, { hole: '2c3c4d6s8d', board: 'AhKdTc7s5h' }),
];
const SHARES = [0.1, 0.2, 0.25, 0.35];
const bet = (amount: number): HorseDecision => ({ action: 'bet', amount, thinkTime: 0 });

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  omahaCardImpactResetCache();
});

function verdictAgainst(build: () => Node, share: number, opponentIsHorse: boolean) {
  omahaCardImpactResetCache();
  const st = build();
  for (const p of st.gs.players ?? [])
    if (p.seat !== st.hero.seat) (p as { is_horse?: boolean }).is_horse = opponentIsHorse;
  const v = riverNoBlockerBetVerdict(
    bet(Math.max(1, Math.floor(share * st.gs.pot))),
    st.hero,
    st.gs,
    null
  );
  return {
    priced: v.priced,
    changed: v.changed,
    action: v.decision.action,
    amount: v.decision.amount ?? null,
    evCheck: v.evCheck,
    evBet: v.evBet,
  };
}

function stripCommentsAndStrings(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}
const KIND_READ = /\.is_horse\b|\bhumanUserIds\b|\bomahaOpponentKindOf\s*\(/;

describe('LAW: the river no-blocker-bet rule never keys on person against Horse', () => {
  it('1. the verdict is the same against a person and against a Horse, and some verdicts are priced', () => {
    let priced = 0;
    let compared = 0;
    for (const build of RIVERS)
      for (const share of SHARES) {
        const person = verdictAgainst(build, share, false);
        const horse = verdictAgainst(build, share, true);
        expect(horse, `share ${share}`).toEqual(person);
        compared++;
        if (person.priced) priced++;
      }
    expect(compared).toBe(RIVERS.length * SHARES.length);
    expect(priced).toBeGreaterThan(0);
  });

  it('2. the module reads no person / Horse label', () => {
    const code = stripCommentsAndStrings(
      readFileSync(join(ENGINE_DIR, 'HorseRiverNoBlockerBet.ts'), 'utf8')
    );
    expect(KIND_READ.test(code)).toBe(false);
  });

  it('3. no engine file outside HorseOmaha* that prices on the response curve or the card-impact model reads one', () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const name of readdirSync(ENGINE_DIR)) {
      if (!name.endsWith('.ts') || name.includes('.test') || name.includes('.fixtures.')) continue;
      if (name.startsWith('HorseOmaha') || name === 'HorseLogic.ts') continue; // scanned and bounded by the identity law
      const code = stripCommentsAndStrings(readFileSync(join(ENGINE_DIR, name), 'utf8'));
      if (
        !/\bomahaSmallBetCurve\s*\(|\bomahaCardImpact\s*\(|\bomahaCardImpactScope\s*\(/.test(code)
      )
        continue;
      scanned++;
      if (KIND_READ.test(code)) offenders.push(name);
    }
    expect(scanned).toBeGreaterThan(0); // HorseRiverNoBlockerBet.ts itself is one
    expect(offenders).toEqual([]);
  });
});
