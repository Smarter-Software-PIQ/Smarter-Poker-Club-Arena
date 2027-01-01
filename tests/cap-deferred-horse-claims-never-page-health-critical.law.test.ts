/**
 * LAW: CAP-DEFERRED HORSE CLAIMS NEVER PAGE DR0:HEALTH_CRITICAL (2027-01-01).
 *
 * Root cause: Migration 20261223065439 introduced the combined daily activity cap
 * (300/600 VIP) and partial payouts (`smarter_private.diamond_challenge_parts`) for
 * monthly rewards larger than one day's cap (`mo_bp_2500_25` = 650 diamonds).
 * At month-end, `fn_ca_horse_claim_due` paid each horse's remaining daily room and
 * deferred the remainder in `public.ca_horse_claim_deferrals` under
 * `DR7:user_over_daily_cap` until Chicago midnight.
 *
 * 1. `fn_ca_diamond_health()` did not join `ca_horse_claim_deferrals`, so 119+
 *    lawfully cap-deferred rewards paged `DR0:health_critical`.
 * 2. `fn_ca_horse_claim_due` discarded the jsonb return of
 *    `claim_daily_challenge_serialized_body` (`PERFORM`), leaving partial payouts
 *    un-deferred until the next tick re-locked the horse just to hit DR7.
 *
 * Hardening:
 * - `fn_ca_diamond_health()` excludes ONLY active `DR7:user_over_daily_cap`
 *   deferrals within 5 minutes of `retry_after` and with >= 48 hours left before
 *   the 7-day expiry (`completed_at >= now() - interval '5 days'`).
 * - Un-deferred rows, `CH3:horse_claim_failed` rows, rows past `retry_after + 5m`,
 *   and cap-deferred rows within 48 hours of expiring STILL alert.
 * - `fn_ca_horse_claim_due` defers partial payouts immediately when `limitReached`
 *   is true while preserving every lock-order and SKIP LOCKED invariant.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(__dirname, '..');
const MIGRATION = '20270101035000_cap_deferred_horse_claims_never_page_health_critical.sql';
const DIR = resolve(ROOT, 'supabase/migrations');

const sql = readFileSync(resolve(DIR, MIGRATION), 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const between = (s: string, tag: string) => {
  const parts = s.split(`$${tag}$`);
  expect(parts.length, `exactly one $${tag}$ block`).toBe(3);
  return parts[1];
};

describe('cap-deferred horse claims never page DR0:health_critical', () => {
  it('pins exact preimage and postimage MD5s for both fn_ca_diamond_health and fn_ca_horse_claim_due', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_diamond_health()=65fa9b6813b84e762d64b298f7a5a427'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_horse_claim_due(integer)=88cfc5b8cbde2247e42b41cdbf457d09'
    );
    expect(sql).toContain("IF md5(before_health) <> '65fa9b6813b84e762d64b298f7a5a427'");
    expect(sql).toContain("IF md5(after_health) <> '81ea174963701dbc7e2212e67b35eab6'");
    expect(sql).toContain("IF md5(before_claim) <> '88cfc5b8cbde2247e42b41cdbf457d09'");
    expect(sql).toContain("IF md5(after_claim) <> '35513f71fe746d5710a31d1ea88c5f67'");
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
  });

  it('fn_ca_diamond_health excludes only active DR7 cap deferrals with >= 48h before expiry and 5m reset grace', () => {
    const healthNew = code(between(sql, 'h_new'));
    expect(healthNew).toContain(
      'LEFT JOIN public.ca_horse_claim_deferrals d ON d.challenge_row_id = u.id'
    );
    // Must only exclude DR7:user_over_daily_cap (never CH3:horse_claim_failed or un-deferred rows)
    expect(healthNew).toContain("d.refused_by = 'DR7:user_over_daily_cap'");
    // Must alert if retry_after passed more than 5 minutes ago (sweep failed to drain after reset)
    expect(healthNew).toContain("d.retry_after > now() - interval '5 minutes'");
    // Must alert if reward is within 48 hours of 7-day expiry (e.g. 30-day rolling cap risk)
    expect(healthNew).toContain("u.completed_at >= now() - interval '5 days'");
    // Must transparently report deferred count when ok
    expect(healthNew).toContain(
      'horse reward(s) are deferred until the daily activity cap resets.'
    );
  });

  it('fn_ca_horse_claim_due immediately defers partial payouts when limitReached is true without adding any blocking lock', () => {
    const claimLoopNew = code(between(sql, 'c_loop_new'));
    expect(claimLoopNew).toContain(
      'v_res := public.claim_daily_challenge_serialized_body(r.user_id, r.id, NULL);'
    );
    expect(claimLoopNew).toContain("IF COALESCE((v_res->>'limitReached')::boolean, false) THEN");
    expect(claimLoopNew).toContain('INSERT INTO public.ca_horse_claim_deferrals AS d');
    expect(claimLoopNew).toContain("'DR7:user_over_daily_cap'");
    expect(claimLoopNew).toContain('v_cap_resets');
    // Must not introduce any blocking row lock or advisory lock
    expect(claimLoopNew).not.toMatch(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/i);
    expect(claimLoopNew).not.toMatch(/\bpg_advisory_xact_lock\(/);
  });

  it('passes migration-function-probes and is classified as a non-engine migration', async () => {
    const probes = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-function-probes.mjs'))
        .href
    );
    expect(probes.missingProbes(sql)).toEqual([]);

    const classifier = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/non-engine-migration.mjs')).href
    );
    expect(classifier.isNonEngineMigration(sql)).toBe(true);
  });

  it('no later migration removes ca_horse_claim_deferrals filtering from fn_ca_diamond_health', () => {
    const later = readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > MIGRATION);
    for (const file of later) {
      const source = readFileSync(resolve(DIR, file), 'utf8');
      if (!source.includes('fn_ca_diamond_health')) continue;
      for (const m of source.matchAll(
        /CREATE OR REPLACE FUNCTION public\.fn_ca_diamond_health\(\)([\s\S]*?)\$function\$([\s\S]*?)\$function\$/g
      )) {
        const b = code(m[2]);
        expect(
          b,
          `${file} must keep ca_horse_claim_deferrals filter in fn_ca_diamond_health`
        ).toContain('ca_horse_claim_deferrals');
        expect(
          b,
          `${file} must keep DR7:user_over_daily_cap check in fn_ca_diamond_health`
        ).toContain('DR7:user_over_daily_cap');
      }
    }
  });
});
