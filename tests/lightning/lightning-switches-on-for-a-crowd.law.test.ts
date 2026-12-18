/**
 * LIGHTNING SWITCHES ON FOR A CROWD, NOT FOR FIVE - LAW (Dan 2026-12-17)
 *
 * Verbatim: "HOW ARE LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE TABLE
 * ANYWAYS?!"
 *
 * The specification (fn_cash_cluster_lightning_thresholds_probe) is 6-max ON 18
 * / OFF 12 and 9-max ON 27 / OFF 18. The 2026-10-23 Classic/Lightning standard
 * (#7858) confused "five ready players FORM A HAND" with "five players SWITCH
 * THE GAME" and stamped on_threshold 5 / off_threshold 4 into every new game
 * from fn_cash_game_create_impl_20260905. 20261218102917 removes the stamp,
 * clears it from the twelve games that carried it, and puts the rule in a
 * CHECK constraint on public.cash_games.
 *
 * If a pin below went red: a migration is stamping a conversion threshold at
 * or below one table again. Do not. The specification answers; an operator
 * who wants a different number writes one above a table (the constraint
 * refuses anything else).
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus, migrationText } from '../helpers/migrationCorpus';

const FIX = '20261218102917_lightning_crowd_switch_reissued_under_its_own_version.sql';
const FIX_VERSION = FIX.slice(0, 14);

describe('a Lightning game switches on for a crowd, not for five', () => {
  const fix = migrationText(FIX);

  it('the creator stops stamping a conversion threshold', () => {
    expect(fix).toContain(
      "jsonb_build_object('always_on',false,'on_threshold',5,'off_threshold',4,'worker_mode','form'))"
    );
    expect(fix).toMatch(
      /- 'on_threshold'::text - 'off_threshold'::text \|\|\s*jsonb_build_object\('always_on',false,'worker_mode','form'\)\)/
    );
    expect(fix).toMatch(/creator still stamps a conversion threshold/);
  });

  it('only the exact creator stamp is cleared; an operator value above a table is kept', () => {
    expect(fix).toMatch(/ruleset_snapshot #>> '\{lightning,on_threshold\}' = '5'/);
    expect(fix).toMatch(/ruleset_snapshot #>> '\{lightning,off_threshold\}' = '4'/);
    expect(fix).toMatch(/the PLO4 1\/2 operator threshold was touched/);
  });

  it('the data refuses a threshold at or below one table', () => {
    expect(fix).toMatch(/ADD CONSTRAINT cash_games_lightning_switches_on_above_one_table CHECK/);
    expect(fix).toMatch(
      /\(ruleset_snapshot #>> '\{lightning,on_threshold\}'\)::numeric > coalesce\(handedness, 6\)\s*\) NOT VALID;/
    );
    expect(fix).toMatch(/VALIDATE CONSTRAINT cash_games_lightning_switches_on_above_one_table;/);
  });

  it('the NLH 0.50/1 game is proved to read the specification after install', () => {
    expect(fix).toMatch(/\(v ->> 'on'\)::integer <> 18 OR \(v ->> 'off'\)::integer <> 12/);
  });

  it('no later migration stamps a five-player conversion threshold or drops the constraint', () => {
    const later = migrationCorpus().filter((m) => m.name.slice(0, 14) > FIX_VERSION);
    for (const m of later) {
      expect(m.sql, m.name).not.toMatch(/'on_threshold'\s*,\s*[1-6]\s*[,)]/);
      expect(m.sql, m.name).not.toMatch(/"on_threshold"\s*:\s*[1-6]\s*[,}]/);
      expect(m.sql, m.name).not.toMatch(
        /DROP CONSTRAINT[^;]*cash_games_lightning_switches_on_above_one_table/
      );
    }
  });
});
