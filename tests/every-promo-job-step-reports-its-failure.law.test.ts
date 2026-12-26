/**
 * LAW: EVERY STEP OF THE PROMO JOB REPORTS ITS OWN FAILURE (2026-12-25).
 *
 * WHY THIS BROKE: each step catches its error so the others still run. The first
 * fix added a report to the three steps it was about and left the two older ones,
 * the zero-leak audit among them, silent. The test called the reporter itself and
 * never broke a step. Here every step is really broken, and a step added later
 * without a report fails the last check.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const STEPS = {
  notice_cleanup: 'fn_ca_purge_horse_notifications(int) returns int',
  leak_audit:
    'fn_ca_promo_run_scheduled_leak_audit(p_lookback_hours integer default 2) returns jsonb',
  heater_scan: 'fn_ca_promo_only_heater_scan(p_limit integer default 25) returns integer',
  rule_notices: 'fn_ca_promo_send_rule_notices(p_limit integer default 50) returns jsonb',
  profit_expiry: 'fn_ca_promo_expire_inactive_profits(p_limit integer default 1) returns jsonb',
};
const REPORTED_BEFORE = ['heater_scan', 'profit_expiry', 'rule_notices'];
let old: PromoStory;
let now: PromoStory;

/** Breaks every step, runs the job once and names the steps that reported. */
function reports(story: PromoStory): string[] {
  for (const signature of Object.values(STEPS))
    story.play(`create or replace function ${signature} language plpgsql as
      $$begin raise exception 'broken on purpose'; end$$;`);
  story.play('delete from ca_promo_leak_audit_runs; select fn_ca_promo_expire_principal(10);');
  return story
    .play(
      `select replace(source,'promo_job:','') from incidents where source like 'promo_job:%' order by 1;`
    )
    .split('\n')
    .filter(Boolean);
}

beforeAll(() => {
  old = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  for (const story of [old, now]) {
    story.play(PROMO_EVENTS + PROMO_WORLD);
    for (const step of [
      '_promo_only_cashouts_are_approved_from_the_15th.sql',
      '_players_and_owners_hear_before_a_promo_deadline.sql',
      '_one_person_has_one_promo_limit.sql',
    ])
      story.migrate(step);
  }
  now.migrate('_every_step_of_the_promo_job_reports_its_own_failure.sql');
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

describe('a broken step of the promo job', () => {
  it('fails on the body it replaces: the leak audit and the cleanup say nothing', () => {
    expect(reports(old)).toEqual(REPORTED_BEFORE);
  });

  it('raises an incident, whichever step it is, and the job still finishes', () => {
    expect(reports(now)).toEqual(Object.keys(STEPS).sort());
  });

  it('has no silent catch left', () => {
    const body = now.play(
      `select prosrc from pg_proc where oid='public.fn_ca_promo_expire_principal(integer)'::regprocedure;`
    );
    const catches = body.split('EXCEPTION WHEN OTHERS THEN').slice(1);
    expect(catches).toHaveLength(Object.keys(STEPS).length);
    for (const handler of catches)
      expect(handler.split(/\bEND;/)[0]).toContain('fn_ca_promo_step_failed(');
  });
});
