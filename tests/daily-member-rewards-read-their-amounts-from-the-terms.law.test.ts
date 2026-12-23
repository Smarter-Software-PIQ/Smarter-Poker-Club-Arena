/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - DAILY MEMBER REWARDS READ THEIR AMOUNTS FROM THE TERMS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 2026-12-06 to 2026-12-22. Daily Member Rewards shipped paying 4 diamonds a
 * date, 12 per 7 dates and 48 per 30 dates, to VIP and free members alike, and
 * nothing for a check-in. No ruling set those numbers. They were literals: in
 * six function bodies, a table constraint, an index predicate, a view, the
 * reward art catalog and the claim card's copy, so nobody could change one
 * without finding all of them, and the card went on saying "Of 12 Left"
 * whatever the database held. In 17 days the programme paid 56 diamonds to 9
 * members while about 60 a day checked in.
 *
 * Migration 20261223045500 moved every amount and limit into one versioned
 * table, smarter_private.daily_v1_reward_terms. This law keeps them there:
 *   1. the owner-approved terms are the rows the migration writes;
 *   2. a later migration that redefines a Daily Member Rewards function does
 *      not spell an amount or a limit in it;
 *   3. the claim surfaces show the numbers the server sends and spell none;
 *   4. a new private route to award_diamonds_v2 is named in the profile guard
 *      in the same file (the 2026-12-06 outage, pinned generally by
 *      daily-missions-and-login-streaks-reach-the-wallet.law.test.ts).
 *
 * scripts/ci/test-member-daily-rewards-postgres.mjs executes the same rules on
 * PostgreSQL: each streak day, the VIP double, both limits, replay and a VIP
 * membership that lapses mid-week.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223045500_daily_member_rewards_pay_a_weekly_check_in_ladder.sql';
const MIG = migrationText(NAME);
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const flat = (s: string) => code(s).replace(/\s+/g, ' ');
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

/** Every `FUNCTION smarter_private.daily_v1_x(...) AS $tag$ body $tag$` in a migration. */
function rewardBodies(sql: string): { name: string; body: string }[] {
  const found: { name: string; body: string }[] = [];
  for (const m of code(sql).matchAll(
    /FUNCTION\s+(smarter_private\.daily_v1_[a-z0-9_]+)\s*\((?:(?!FUNCTION\s)[\s\S])*?\bAS\s+(\$[a-z0-9_]*\$)([\s\S]*?)\2/gi
  ))
    found.push({ name: m[1], body: m[3] });
  return found;
}
// An amount or a limit written into a body: "diamonds=4", "amount=4", "+4<=", ">=12", ">48", "awarded ... =4".
const SPELLED =
  /\b(?:diamonds|amount)\s*=\s*\d|[+]\s*\d+\s*[<>]=?|[<>]=?\s*(?:4|12|48|60|120|600|1200)\b|awarded'\)::integer\s*=\s*\d/;

describe('LAW: Daily Member Rewards read their amounts from the terms', () => {
  it('the terms the owner approved on 2026-12-22 are the rows the migration writes', () => {
    const sql = flat(MIG);
    expect(sql).toContain('CREATE TABLE smarter_private.daily_v1_reward_terms (');
    // Version 1 is what the programme opened with, so a dated correction still pays it.
    expect(sql).toContain(
      "(1, '-infinity', ARRAY[0,0,0,0,0,0,0], ARRAY[0,0,0,0,0,0,0], 4, 4, 4, 4, 12, 12, 48, 48,"
    );
    // Version 2: the weekly ladder, VIP double, missions 5 and 10, 60 and 600, 120 and 1,200, no 7-date limit.
    expect(sql).toContain(
      "(2, (now() AT TIME ZONE 'America/Chicago')::date + 1, ARRAY[5,5,10,10,15,15,40], ARRAY[10,10,20,20,30,30,80], 5, 10, 60, 120, NULL, NULL, 600, 1200,"
    );
    // Terms in force are never rewritten, and members never read the table.
    expect(sql).toContain(
      'CREATE TRIGGER daily_reward_terms_are_versioned BEFORE INSERT OR UPDATE OR DELETE ON smarter_private.daily_v1_reward_terms'
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE smarter_private.daily_v1_reward_terms FROM PUBLIC, anon, authenticated, service_role;'
    );
    // The journal holds any whole amount: the constraint and the view stop naming one.
    expect(sql).toContain('CHECK (diamonds >= 0)');
    expect(sql).toContain(
      '(SELECT count(*) FROM smarter_private.daily_v1_days WHERE diamonds>0) AS funded_receipts'
    );
    expect(sql).not.toMatch(/diamonds\s*=\s*4|diamonds IN/i);
  });

  it('the issuer pays both programme actions what the terms owe, and nothing else decides the amount', () => {
    expect(MIG).toContain("IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin') THEN");
    expect(MIG).toContain('v_requested := COALESCE(smarter_private.daily_v1_owed(p_user_id,');
    // The share-streak multiplier applies to neither: the VIP double is the terms' own.
    expect(MIG).toContain(
      "IF p_action_key IN ('daily_v1_mission', 'daily_v1_checkin', 'vip_stipend')"
    );
    // The catalog numbers are copied from the terms, never typed.
    const sql = flat(MIG);
    expect(sql).toContain(
      "UPDATE public.diamond_reward_catalog SET diamonds=(SELECT t.mission FROM smarter_private.daily_v1_reward_terms t WHERE t.version=2) WHERE action_key='daily_v1_mission';"
    );
    expect(sql).toContain(
      "SELECT 'daily_v1_checkin',t.checkin[1],1,true,false,'daily',true FROM smarter_private.daily_v1_reward_terms t WHERE t.version=2;"
    );
    // The check-in is admitted once per Chicago date, only from the reward RPC.
    expect(MIG).toContain(
      "OR p_reference_id IS DISTINCT FROM 'daily_v1_checkin:'||p_user_id||':'||((now() AT TIME ZONE 'America/Chicago')::date)"
    );
    // Every edited source is pinned before it is touched and compared after.
    for (const pin of [
      '1ddaa4a48a0f072088dfd9e1979f3897',
      '7337b00fdbc478d3ffa96a4394ba3445',
      'be78829bb1d955ec2b7fb59c226f0dae',
    ])
      expect(code(MIG)).toContain(pin);
    expect(MIG).toContain('after_definition IS DISTINCT FROM edited');
  });

  it('the check-in route is named in the profile guard by the file that creates it', () => {
    expect(MIG).toContain("OR v_stack ~ 'function smarter_private[.]daily_v1_settle_checkin[(]'");
    expect(MIG).toContain(
      "PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns',"
    );
    // It opens no issuer to a browser role and writes no wallet itself.
    expect(code(MIG)).not.toMatch(/GRANT\s+EXECUTE|UPDATE\s+public\.profiles/i);
  });

  it('no Daily Member Rewards function, here or in a later migration, spells an amount or a limit', () => {
    const later = migrationNames().filter((n) => n >= NAME);
    expect(later).toContain(NAME);
    const spelled: string[] = [];
    let seen = 0;
    for (const n of later) {
      for (const { name, body } of rewardBodies(migrationText(n))) {
        seen += 1;
        const hit = SPELLED.exec(body);
        if (hit) spelled.push(`${n}: ${name} spells "${hit[0]}"`);
      }
    }
    // The scan sees the functions this migration defines, the payers among them.
    expect(seen).toBeGreaterThanOrEqual(12);
    expect(spelled).toEqual([]);
    // And it would have caught the bodies this replaced.
    const opening = rewardBodies(
      migrationText('20261207235143_preserve_verified_daily_mission_progress.sql')
    );
    expect(opening.filter(({ body }) => SPELLED.test(body)).map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'smarter_private.daily_v1_settle_missions',
        'smarter_private.daily_v1_cap_usage',
        'smarter_private.daily_v1_record_staff_correction',
      ])
    );
  });

  // A bare "SELECT 4" is not an amount the scan above can recognise, so the two
  // functions that decide what is owed must also be seen reading the terms.
  it('what is owed is read from the terms in the newest definition of each function', () => {
    const newest = new Map<string, string>();
    for (const n of migrationNames().filter((name) => name >= NAME))
      for (const { name, body } of rewardBodies(migrationText(n))) newest.set(name, body);
    const amount = newest.get('smarter_private.daily_v1_amount') ?? '';
    expect(amount).toMatch(/smarter_private\.daily_v1_terms\(\s*d\s*\)/);
    for (const column of ['mission', 'mission_vip', 'checkin', 'checkin_vip'])
      expect(amount, column).toMatch(new RegExp(`\\bt\\.${column}\\b`));
    expect(newest.get('smarter_private.daily_v1_owed') ?? '').toContain(
      'smarter_private.daily_v1_amount('
    );
  });

  it('the claim surfaces show the numbers the server sends and spell none', () => {
    for (const file of ['MemberRewardCard.tsx', 'memberRewards.ts', 'RewardGateway.tsx']) {
      const source = read('src/components/member-rewards/' + file);
      expect(source, file).not.toMatch(/\b\d+ Diamonds?\b|Of \d+ Left/);
    }
    const card = read('src/components/member-rewards/MemberRewardCard.tsx');
    expect(card).toContain('const terms = state.terms;');
    expect(card).toContain("meter('Rolling 30 Days', state.remaining30, terms?.window30Limit)");
    expect(read('public/rewards/daily-v2/catalog.json')).not.toMatch(/4 Diamonds|4 \/ 12 \/ 48/);
    // The release document states the terms and where they live.
    const doc = read('docs/DAILY-MEMBER-REWARDS-RELEASE.md');
    expect(doc).toContain('smarter_private.daily_v1_reward_terms');
    expect(doc).not.toMatch(/Four Program Diamonds Per Date/);
  });
});
