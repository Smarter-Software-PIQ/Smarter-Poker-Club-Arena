/**
 * LAW: A RULE THAT LEAVES SATELLITES ALONE READS THE EVENT'S OWN STATEMENT, NOT THE SILENCE OF A CONTEXT IT DOES NOT TRUST
 * (PLO lane job ownline31, 2026-12-26; docs/horse-root-causes.d/a-satellite-that-does-not-say-so-was-priced-as-a-tournament.md).
 *
 * `trustedTournamentContext(gs)` is undefined for a context that is not complete, and a satellite's context is not
 * complete until its entry closes. So `trustedTournamentContext(gs)?.satellite === true` is false in every satellite
 * hand dealt before that, although gs.tournament.satellite is true: the rule that meant to leave satellites alone
 * priced them. Four sites remain listed here by the function that holds them (all off, one closed by its next
 * condition) and the list only shrinks: a new rule asks gs.tournament (or a checked context) whether the event SAYS it
 * is not a satellite. Local aliases (`const stage = trustedTournamentContext(gs); if (stage?.satellite === true) ...`)
 * are caught the same way so splitting the check across two lines never hides a silent exclusion.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** function -> why it is still here. Only shrinks; each option closes its own before it may act. */
const KNOWN: Readonly<Record<string, string>> = {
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
const ALIAS_DECL = /\b(?:const|let|var)\s+(\w+)\s*=\s*trustedTournamentContext\(\s*\w+\s*\)\s*;?/;

/** The functions of a source whose code holds the pattern, directly or through a local alias (comments are not code). */
export function silentExclusions(text: string): string[] {
  let owner = '?';
  const aliases = new Set<string>();
  return text.split('\n').flatMap((line) => {
    const m =
      /^(?:export )?(?:async )?function (\w+)/.exec(line) ??
      /^ {2}(?:private |public )?static (?:async )?(\w+)\(/.exec(line);
    if (m) {
      owner = m[1]!;
      aliases.clear();
    }
    if (/^\s*(\*|\/\/|\/\*)/.test(line)) return [];
    const decl = ALIAS_DECL.exec(line);
    if (decl) aliases.add(decl[1]!);
    if (SILENT.test(line)) return [owner];
    if (line.trimStart().startsWith('satellite:')) return [];
    for (const alias of aliases) {
      if (new RegExp(`\\b${alias}\\?\\.satellite\\b`).test(line)) return [owner];
    }
    return [];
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

  it('the reader sees the pattern in code, directly or through a local alias, and not in a comment', () => {
    const src = [
      'function aNewRule(gs: X) {',
      '  // trustedTournamentContext(gs)?.satellite in a sentence',
      '  if (trustedTournamentContext(gs)?.satellite === true) return null;',
      '}',
    ].join('\n');
    expect(silentExclusions(src)).toEqual(['aNewRule']);
    const aliased = [
      'function anAliasedRule(gs: X) {',
      '  const publicStage = trustedTournamentContext(gs);',
      '  if (publicStage?.satellite === true) return null;',
      '}',
    ].join('\n');
    expect(silentExclusions(aliased)).toEqual(['anAliasedRule']);
    const checked = [
      'function aCheckedRule(gs: X) {',
      '  if (gs.tournament?.satellite === true) return null;',
      '  const publicStage = trustedTournamentContext(gs);',
      '  if (!publicStage || publicStage.satellite === true) return null;',
      '  return true;',
      '}',
    ].join('\n');
    expect(silentExclusions(checked)).toEqual([]);
    expect(silentExclusions('  if (gs.tournament?.satellite !== false) return null;')).toEqual([]);
  });
});
