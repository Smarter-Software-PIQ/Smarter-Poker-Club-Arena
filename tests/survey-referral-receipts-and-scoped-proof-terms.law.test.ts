/**
 * ===========================================================================
 *  LAW: SURVEY REFERRAL RECEIPTS ARE VALIDATED PER REFEREE, AND SCOPED
 *       POST-DEPLOY PROOFS READ TERMS FROM THE SERVED CLIENT SHA
 * ===========================================================================
 *
 * WHAT HAPPENED (2026-12-26 and 2026-12-27).
 *
 * 1. On 2026-12-26, player kingfish legitimately referred two distinct players
 *    who completed the Player Survey (referees 88929a60 and b93559cd), each
 *    recorded in public.player_survey_referral_chip_awards (PK referee_id)
 *    with its own op_id. public.fn_sp_digest_promo_chips(date) only exempted
 *    'Midway Verified Club Referral' from dup_auto, so the morning digest
 *    reported "1 promo payment broke a promo rule: kingfish (automated promo
 *    paid twice)".
 *
 * 2. On 2026-12-26 and 2026-12-27, Live desktop table layout on the published
 *    client (5x on Dec 27) and Exact published hero celebration proof failed
 *    with PRODUCTION_ADVANCED_DURING_PROOF because both scoped proof jobs ran
 *    from main HEAD (which had a newer TERMS_REVISION) against LIVE_SHA without
 *    checking out LIVE_SHA's src/components/legal/legalDates.ts, and
 *    desktop-table-layout-proof also lacked the mid-proof forward-publish
 *    superseded check.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const MIGRATION = '20261227173500_survey_referral_receipts_in_promo_digest.sql';
const sql = readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
const workflow = parse(
  readFileSync(join(ROOT, '.github/workflows/post-deploy-e2e.yml'), 'utf8')
) as any;

const stripComments = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');
const functionBodies = (s: string, name: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(s.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = s.indexOf(tag[1], start);
    out.push(s.slice(m.index, end < 0 ? s.length : end));
  }
  return out;
};
const laterMigrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > MIGRATION)
    .sort();

describe('LAW: survey referral payouts are validated against player_survey_referral_chip_awards', () => {
  it('is a single-transaction, short-budget, pinned, probed migration', () => {
    expect(MIGRATION.length).toBeLessThanOrEqual(60);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '8s';/);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_sp_digest_promo_chips\(date\)=d110535d8815e3d236730620cb14d569$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_digest_promo_chips$/m);
    expect(sql).toContain(
      "('public.fn_sp_digest_promo_chips(date)', 'ba4dc3fb0fca2da72efc36b172c7d45c')"
    );
    expect(sql).toContain('p.proacl IS NOT DISTINCT FROM v_acl');
  });

  it('exempts Player Survey Referral from dup_auto and validates receipts + duplicate op_ids', () => {
    expect(sql).toContain('SURVEY_REFERRAL_RECEIPT_INTEGRITY_20261227');
    expect(sql).toContain("AND d.notes IS DISTINCT FROM 'Player Survey Referral: 10 Chips'");
    expect(sql).toContain('survey_referral_violations AS (');
    expect(sql).toContain('FROM public.player_survey_referral_chip_awards r');
    expect(sql).toContain("WHERE r.op_id::text = d.metadata ->> 'op_id'");
    expect(sql).toContain('AND r.referrer_id = d.to_user_id');
    expect(sql).toContain('HAVING count(*) > 1');
    expect(sql).toContain('FROM survey_referral_violations s');
  });

  it('every later whole-body redefinition of fn_sp_digest_promo_chips keeps survey referral receipt validation', () => {
    for (const file of laterMigrations()) {
      const content = stripComments(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      for (const body of functionBodies(content, 'fn_sp_digest_promo_chips')) {
        const flat = squash(body);
        expect(flat, file).toContain('player_survey_referral_chip_awards');
        expect(flat, file).toContain('midway_referral_receipts');
        expect(flat, file).toContain("md5('vip-signup-challenge-chips:' || d.to_user_id::text)");
      }
    }
  });
});

describe('LAW: scoped post-deploy proofs align Terms revision to LIVE_SHA and classify forward publishes as superseded', () => {
  for (const jobName of ['hero-celebration-proof', 'desktop-table-layout-proof']) {
    it(`${jobName} checks out LIVE_SHA legalDates.ts before running Playwright`, () => {
      const steps = workflow.jobs[jobName].steps as {
        id?: string;
        name?: string;
        if?: string;
        run?: string;
      }[];
      const liveIdx = steps.findIndex((s) => s.id === 'live');
      const alignIdx = steps.findIndex((s) =>
        /git checkout "\$LIVE_SHA" -- src\/components\/legal\/legalDates\.ts/.test(s.run ?? '')
      );
      const firstPlaywrightIdx = steps.findIndex((s) => /npx playwright test/.test(s.run ?? ''));
      expect(liveIdx).toBeGreaterThan(-1);
      expect(alignIdx).toBeGreaterThan(liveIdx);
      expect(firstPlaywrightIdx).toBeGreaterThan(alignIdx);
      expect(String(steps[alignIdx].if)).toContain("steps.live.outputs.ready == 'true'");
    });
  }

  it('desktop-table-layout-proof classifies mid-proof forward publishes as superseded for both desktop and phone', () => {
    const steps = workflow.jobs['desktop-table-layout-proof'].steps as {
      id?: string;
      if?: string;
      run?: string;
    }[];
    for (const stepId of ['measure', 'phone']) {
      const step = steps.find((s) => s.id === stepId);
      expect(step, stepId).toBeDefined();
      const run = String(step?.run ?? '');
      expect(run, stepId).toContain('verdict=passed');
      expect(run, stepId).toContain('verdict=superseded');
      expect(run, stepId).toContain('git merge-base --is-ancestor "$LIVE_SHA" "$SERVED"');
      expect(run, stepId).toContain('[ "$SERVED" != "$LIVE_SHA" ] || exit "$code"');
    }
  });

  for (const jobName of ['private-record-client-proof', 'stats-pagination-proof']) {
    it(`${jobName} aligns LIVE_SHA legalDates.ts before running Playwright`, () => {
      const steps = workflow.jobs[jobName].steps as { id?: string; run?: string }[];
      const alignIdx = steps.findIndex((s) =>
        /git checkout "\$LIVE_SHA" -- src\/components\/legal\/legalDates\.ts/.test(s.run ?? '')
      );
      const pwIdx = steps.findIndex((s) => /npx playwright test/.test(s.run ?? ''));
      expect(alignIdx, jobName).toBeGreaterThan(-1);
      expect(pwIdx, jobName).toBeGreaterThan(-1);
      expect(alignIdx, jobName).toBeLessThanOrEqual(pwIdx);
      if (alignIdx === pwIdx) {
        const run = String(steps[pwIdx].run ?? '');
        expect(
          run.indexOf('git checkout "$LIVE_SHA" -- src/components/legal/legalDates.ts')
        ).toBeLessThan(run.indexOf('npx playwright test'));
      }
    });
  }

  it('every migration @live-proof avoids comparing raw jsonb (->) directly against numeric or string literals', () => {
    const files = readdirSync(MIGRATIONS_DIR).filter(
      (f) => /^\d{14}_.*\.sql$/.test(f) && f >= '20261227173500'
    );
    for (const file of files) {
      const content = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      for (const line of content.split('\n')) {
        if (!/^--\s*@live-proof:/.test(line)) continue;
        expect(
          line,
          `${file}: use ->> (text extraction) instead of raw jsonb -> against literal`
        ).not.toMatch(/(?<!-)->\s*'[^']+'\s*(?:=|<>|!=|<|>)\s*(?:\d+|'[^']*')/);
      }
    }
  });
});
