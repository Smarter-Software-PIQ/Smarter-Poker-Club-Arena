/**
 * LAW (bettor3, 2026-12-28): a price that faces a wager says what it reads of the opponent in a TOURNAMENT.
 *
 * Root cause: docs/horse-root-causes.d/omaha-tournament-facing-bet-price-read-nothing-about-the-bettor.md. Every read of
 * the bettor inside the Omaha facing-bet price carried `!isTournamentMode(gs)`. Each was right on its own (its evidence
 * was cash), and together they left the tournament price with one fixed stranger. No list said so, so nobody saw it for
 * five weeks.
 *
 * The rule: in every function of HorseLogic.ts that prices or answers a wager (PRICE_NAME), each leg that says "not a
 * tournament" is declared in docs/horse-facing-price-cash-only-legs.json with what it reads and what a tournament reads
 * instead: an option by name, `blind` with the reason, or `not_a_read`. A named option must have a leg of its own in the
 * same function that asks FOR a tournament. A new cash-only read cannot be added in silence.
 *
 * What it does not check: that a blind leg should stay blind, or that a price reads anything outside these legs.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..', '..');
const RECORD = 'docs/horse-facing-price-cash-only-legs.json';
const PRICE_NAME = /FacingBet|FacingWager|RiverCall|TurnCall|AllInCall|CallDown|TurnRiverRaise/;

interface Leg {
  reads: 'bettor' | 'people' | 'field' | 'none';
  tournament: 'blind' | 'not_a_read' | { option: string };
  why: string;
}
interface Found {
  /** function#declared name, or function#if(names read before the leg) */
  cashOnly: string[];
  /** function|option of every declaration that asks for a tournament */
  tournamentOptions: Set<string>;
}

function legsOf(text: string): Found {
  const src = ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true);
  const isCall = (n: ts.Node): boolean =>
    ts.isCallExpression(n) && n.expression.getText(src) === 'isTournamentMode';
  const cashOnly: string[] = [];
  const tournamentOptions = new Set<string>();
  const holderOf = (n: ts.Node): ts.VariableDeclaration | ts.IfStatement | ts.Node => {
    let p: ts.Node = n;
    while (p.parent && !ts.isVariableDeclaration(p) && !ts.isIfStatement(p) && !ts.isBlock(p))
      p = p.parent;
    return p;
  };
  const namesOf = (e: ts.Expression): string => {
    const names: string[] = [];
    const walk = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) return;
      if (ts.isPropertyAccessExpression(n)) {
        names.push(n.name.text);
        return;
      }
      if (ts.isIdentifier(n)) names.push(n.text);
      ts.forEachChild(n, walk);
    };
    walk(e);
    return [...new Set(names)].join(',');
  };
  const visit = (n: ts.Node, fn: string | null): void => {
    const name =
      (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name
        ? n.name.getText(src)
        : fn;
    if (name !== null && PRICE_NAME.test(name) && isCall(n)) {
      const negated =
        ts.isPrefixUnaryExpression(n.parent) &&
        n.parent.operator === ts.SyntaxKind.ExclamationToken;
      const holder = holderOf(n);
      if (negated) {
        const at = ts.isVariableDeclaration(holder)
          ? holder.name.getText(src)
          : ts.isIfStatement(holder)
            ? `if(${namesOf(holder.expression)})`
            : 'statement';
        cashOnly.push(`${name}#${at}`);
      } else if (ts.isVariableDeclaration(holder)) {
        for (const m of holder.getText(src).matchAll(/opts\.(\w+) === true/g))
          tournamentOptions.add(`${name}|${m[1]}`);
      }
    }
    ts.forEachChild(n, (c) => visit(c, name));
  };
  visit(src, null);
  return { cashOnly, tournamentOptions };
}

function problems(text: string, legs: Record<string, Leg>): string[] {
  const found = legsOf(text);
  const out: string[] = [];
  for (const k of found.cashOnly)
    if (!legs[k])
      out.push(
        `${k}: a price that faces a wager stands aside in a tournament here and no line of ${RECORD} says what a tournament reads instead`
      );
  for (const k of found.cashOnly.filter((x, i) => found.cashOnly.indexOf(x) !== i))
    out.push(`${k}: two legs share this name`);
  for (const [k, leg] of Object.entries(legs)) {
    if (!found.cashOnly.includes(k)) {
      out.push(`${k}: declared, and the source has no such leg`);
      continue;
    }
    if (typeof leg.why !== 'string' || leg.why.length < 30) out.push(`${k}: no reason`);
    if (!['bettor', 'people', 'field', 'none'].includes(leg.reads)) out.push(`${k}: reads what?`);
    if ((leg.reads === 'none') !== (leg.tournament === 'not_a_read'))
      out.push(`${k}: a leg that reads nobody is not_a_read, and only such a leg`);
    if (typeof leg.tournament === 'object') {
      const at = `${k.split('#')[0]}|${leg.tournament.option}`;
      if (!found.tournamentOptions.has(at))
        out.push(
          `${k}: ${leg.tournament.option} has no leg in the same price that asks for a tournament`
        );
    } else if (leg.tournament !== 'blind' && leg.tournament !== 'not_a_read')
      out.push(`${k}: tournament is an option, blind or not_a_read`);
  }
  return out;
}

const SOURCE = readFileSync(join(ROOT, 'server/src/engine/HorseLogic.ts'), 'utf8');
const record = JSON.parse(readFileSync(join(ROOT, RECORD), 'utf8')) as {
  schema: string;
  legs: Record<string, Leg>;
};

describe('a price that faces a wager names its tournament read', () => {
  it('every cash-only leg of the engine source is declared, and every declaration is a leg', () => {
    expect(record.schema).toBe('horse-facing-price-cash-only-legs/v1');
    // not vacuous: the Omaha facing-bet price alone has more than twenty
    expect(
      legsOf(SOURCE).cashOnly.filter((k) => k.startsWith('omahaFacingBetEvCount#')).length
    ).toBeGreaterThan(20);
    expect(problems(SOURCE, record.legs)).toEqual([]);
  });

  it('the fault it is for: a read added for cash alone is refused until it says what a tournament reads', () => {
    const text = `
      function omahaFacingBetEvCount(gs, opts) {
        const hisRead = opts.newRead === true && !isTournamentMode(gs);
        const his = opts.tournamentRead === true && isTournamentMode(gs);
        if (verdict && hisRead && !isTournamentMode(gs)) return 1;
      }
      function somethingElse(gs) { const rake = !isTournamentMode(gs); }`;
    const why = 'a reason that is long enough to say something';
    expect(problems(text, {})).toHaveLength(2);
    expect(problems(text, {})[0]).toContain('omahaFacingBetEvCount#hisRead');
    const said: Record<string, Leg> = {
      'omahaFacingBetEvCount#hisRead': {
        reads: 'bettor',
        tournament: { option: 'tournamentRead' },
        why,
      },
      'omahaFacingBetEvCount#if(verdict,hisRead)': { reads: 'people', tournament: 'blind', why },
    };
    expect(problems(text, said)).toEqual([]);
    // an option that has no tournament leg there, a missing reason, a stale line
    const key = 'omahaFacingBetEvCount#hisRead';
    expect(
      problems(text, { ...said, [key]: { reads: 'bettor', tournament: { option: 'other' }, why } })
    ).toHaveLength(1);
    expect(
      problems(text, { ...said, [key]: { reads: 'bettor', tournament: 'blind', why: '' } })
    ).toHaveLength(1);
    expect(problems(text, { ...said, 'omahaFacingBetEvCount#gone': said[key]! })).toHaveLength(1);
  });
});
