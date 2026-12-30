/**
 * LAW: A RULE THAT LEAVES SATELLITES ALONE READS THE EVENT'S OWN STATEMENT, NOT THE SILENCE OF A CONTEXT IT DOES NOT TRUST
 * (PLO lane job ownline31, 2026-12-26; docs/horse-root-causes.d/a-satellite-that-does-not-say-so-was-priced-as-a-tournament.md).
 *
 * `trustedTournamentContext(gs)` is undefined for a context that is not complete, and a satellite's context is not
 * complete until its entry closes. So `trustedTournamentContext(gs)?.satellite === true` is false in every satellite
 * hand dealt before that, although gs.tournament.satellite is true: the rule that meant to leave satellites alone
 * priced them. Four sites were written that way; none of the options behind them is on. They are listed here by the
 * function that holds them and the list only shrinks: a new rule asks gs.tournament (or a checked context) whether the
 * event SAYS it is not a satellite.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** function -> why it is still here. Only shrinks; each option closes its own before it may act. */
const KNOWN: Readonly<Record<string, string>> = {
  holdemThreeBettorAllInFourBetReference:
    'holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange, off: a satellite before entry closes is priced',
  holdemJammersShownJamsReference:
    'holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams, off: a satellite before entry closes is priced',
  holdemOpponentJamRateReference:
    'holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate, off: a satellite before entry closes is priced',
  holdemTournamentFirstBetPriced:
    'holdemTournamentFirstBetIsPricedOnPeople, off: a satellite before entry closes is priced',
  holdemTournamentPostflopParity:
    "closed by the next test in the same condition: the payout of an incomplete context reads 'unknown'",
};
const SILENT = /trustedTournamentContext\(\s*\w+\s*\)\?\.satellite/;

/** The functions of a source whose code holds the pattern (comments are not code). */
export function silentExclusions(text: string): string[] {
  let owner = '?';
  return text.split('\n').flatMap((line) => {
    const m =
      /^(?:export )?(?:async )?function (\w+)/.exec(line) ??
      /^ {2}(?:private |public )?static (?:async )?(\w+)\(/.exec(line);
    if (m) owner = m[1]!;
    return SILENT.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line) ? [owner] : [];
  });
}

describe('a rule that leaves satellites alone reads the event itself', () => {
  it('no function but the known four asks an untrusted context whether the event is a satellite', () => {
    const found = readdirSync(__dirname, { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && e.name.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(e.name))
      .flatMap((e) => silentExclusions(readFileSync(join(e.parentPath, e.name), 'utf8')));
    expect([...new Set(found)].sort()).toEqual(Object.keys(KNOWN).sort());
    expect(found.length, 'one site each').toBe(Object.keys(KNOWN).length);
  });

  it('the reader sees the pattern in code and not in a comment', () => {
    const src = [
      'function aNewRule(gs: X) {',
      '  // trustedTournamentContext(gs)?.satellite in a sentence',
      '  if (trustedTournamentContext(gs)?.satellite === true) return null;',
      '}',
    ].join('\n');
    expect(silentExclusions(src)).toEqual(['aNewRule']);
    expect(silentExclusions('  if (gs.tournament?.satellite !== false) return null;')).toEqual([]);
  });
});
