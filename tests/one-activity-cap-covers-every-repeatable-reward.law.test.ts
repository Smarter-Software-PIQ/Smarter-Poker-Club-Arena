/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - ONE ACTIVITY CAP COVERS EVERY REPEATABLE DIAMOND REWARD
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Until 2026-12-23 what a person could earn in a date depended on which
 * function paid it: 110 / 150 written into award_diamonds_v2 and copied into
 * the bonus readout, 4,000 for Challenges and 2,000 for trivia in
 * diamond_engine_daily_caps, no limit for easter eggs, and nothing that added
 * them up. Over the engine lines the only answer was an exception.
 *
 * The owner approved one cap on 2026-12-22: 300 diamonds a Chicago date and
 * 3,000 per 30 rolling dates, VIP 600 and 6,000, social 50 a date inside it,
 * an easter egg at most 100. This law keeps it in one place:
 *   1. the approved limits are the row the migration writes;
 *   2. every credit is counted and checked in the journal trigger, outside the
 *      block that is allowed to fail quietly;
 *   3. each award path asks for its room and answers "limit reached" itself;
 *   4. a later migration does not write a limit of its own into a body that
 *      pays activity, and does not drop the count from the trigger;
 *   5. the cap never reads is_horse. The lifetime grant does, by the owner's
 *      order, and it is the only function here that may.
 *
 * scripts/ci/test-diamond-activity-cap-postgres.mjs runs the same rules on
 * PostgreSQL: every path, the window, replays and concurrent awards.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223065439_one_activity_cap_covers_every_repeatable_diamond_reward.sql';
const MIG = migrationText(NAME);
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const flat = (s: string) => code(s).replace(/\s+/g, ' ');
const sql = flat(MIG);
const later = () => migrationNames().filter((name) => name > NAME);
const PAYS_ACTIVITY =
  /award_diamonds_v2|add_diamonds_to_balance|claim_daily_challenges?_serialized_body|award_trivia_run_before_phase9_v4|fn_trivia_prize_wheel_spin|diamond_activity_/;

describe('LAW: one activity cap covers every repeatable diamond reward', () => {
  it('the limits the owner approved on 2026-12-22 are the row the migration writes', () => {
    expect(sql).toContain('CREATE TABLE smarter_private.diamond_activity_terms (');
    expect(sql).toContain(
      "VALUES (1, (now() AT TIME ZONE 'America/Chicago')::date, 300, 600, 3000, 6000, 50, 100,"
    );
    expect(sql).toContain('Activity Limits In Force Are Never Rewritten');
  });

  it('replaces the separate Challenge and trivia caps and brings easter eggs inside', () => {
    expect(sql).toMatch(
      /SET max_per_user_per_day=NULL, max_per_user_per_day_vip=NULL,[^;]*WHERE engine IN \('daily_challenges','daily_missions','trivia','club_arena_daily'\)/
    );
    expect(sql).toContain(
      "SET counts_toward_daily_cap=true WHERE action_key IN ('easter_egg','training_reward','challenge')"
    );
  });

  it('counts and checks every credit before the bookkeeping that may fail quietly', () => {
    expect(MIG).toMatch(
      /PERFORM smarter_private\.diamond_activity_record\(NEW\.user_id,[\s\S]{0,400}?NEW\.amount\);\n    BEGIN\n        IF COALESCE\(NEW\.issuance_class/
    );
    // The refusal keeps the text the training settlement, the academy ledger and the horse claim run read.
    expect(MIG).toContain(
      "'DR7:user_over_daily_cap: promotional issuance refused (activity limit reached:"
    );
  });

  it('reads the room and writes the count under the wallet row lock', () => {
    for (const fn of ['diamond_activity_lock_room', 'diamond_activity_record']) {
      const body = MIG.slice(MIG.indexOf(`CREATE FUNCTION smarter_private.${fn}(`));
      expect(body.indexOf('FOR NO KEY UPDATE'), fn).toBeGreaterThan(0);
      expect(body.indexOf('FOR NO KEY UPDATE'), fn).toBeLessThan(
        body.indexOf('diamond_activity_allowance(')
      );
    }
  });

  it('answers "limit reached" in each path instead of raising, and keeps what is owed claimable', () => {
    expect(MIG).toContain("'error', 'activity_limit', 'limit_reached', true");
    expect(MIG).toContain("'limitedIds', to_jsonb(v_limited_ids)");
    expect(MIG).toContain("'limit_reached', v_limit_reached");
    expect(MIG).toContain(
      "RETURN jsonb_build_object('success',false,'error','activity_limit','limit_reached',true); END IF;"
    );
    const service = readFileSync(
      resolve(process.cwd(), 'src/services/DailyChallengeService.ts'),
      'utf8'
    );
    expect(service).toContain('paid.limitedIds');
  });

  it('tells no account apart by is_horse, except the lifetime grant the owner stopped', () => {
    const uses = [...code(MIG).matchAll(/is_horse/g)];
    expect(uses).toHaveLength(1);
    expect(code(MIG)).toContain('IF COALESCE(v_profile.is_horse, false) THEN');
    expect(sql).toContain("'reason', 'lifetime_grant_stopped_for_horses'");
  });

  it('no later migration writes a limit into a body that pays activity, or drops the count', () => {
    const offenders: string[] = [];
    for (const name of later()) {
      const text = code(migrationText(name));
      if (
        /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_diamond_earn_ledger\b/i.test(text) &&
        !text.includes('smarter_private.diamond_activity_record(')
      )
        offenders.push(`${name}: redefines the journal trigger without the activity count`);
      if (
        PAYS_ACTIVITY.test(text) &&
        /THEN\s+(?:150|600|4500|6000)\s+ELSE\s+(?:110|300|3300|3000)\b/i.test(text)
      )
        offenders.push(`${name}: writes an activity limit into a function body`);
      if (
        /UPDATE\s+public\.diamond_engine_daily_caps[\s\S]{0,400}?max_per_user_per_day(?:_vip)?\s*=\s*\d[\s\S]{0,400}?'(?:daily_challenges|trivia)'/i.test(
          text
        )
      )
        offenders.push(`${name}: gives Challenges or trivia a separate daily cap again`);
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });
});
