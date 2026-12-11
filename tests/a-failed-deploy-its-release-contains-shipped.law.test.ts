/**
 * LAW - A FAILED DEPLOY THAT A SHIPPED RELEASE CONTAINS DID SHIP (2026-12-11)
 *
 * On 2026-12-10 engine attempt c7967faa failed at stage observe; release
 * 002233c5, which contains it, shipped four hours later. The daily digest
 * still raised deploy_failed (alert 455398) because the database had no git
 * ancestry. Migration 20261211142313 adds an insert-only containment table,
 * its one service-role writer and the metrics rule; the release workflow
 * records containment after the receipt, best effort.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = readFileSync(
  join(ROOT, 'supabase/migrations/20261211142313_a_failed_deploy_its_release_contains_shipped.sql'),
  'utf8'
);
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/auto-deploy-hetzner.yml'), 'utf8');
const RECORDER = readFileSync(
  join(ROOT, 'scripts/ci/record-engine-release-containment.mjs'),
  'utf8'
);

describe('a failed deploy that a shipped release contains did ship (2026-12-11)', () => {
  it('records containment in an insert-only table and never rewrites a receipt', () => {
    expect(MIG).toContain('CREATE TABLE IF NOT EXISTS public.ca_engine_release_containment');
    expect(MIG).toContain('UNIQUE (shipped_attempt_id, contained_sha)');
    expect(MIG).toContain('ON CONFLICT (shipped_attempt_id, contained_sha) DO NOTHING');
    expect(MIG).not.toMatch(/UPDATE\s+public\.ca_engine_deploy_attempts/i);
    expect(MIG).not.toMatch(/ALTER TABLE public\.ca_engine_deploy_attempts/i);
  });

  it('keeps the containment table and its writer out of client reach', () => {
    expect(MIG).toContain(
      'ALTER TABLE public.ca_engine_release_containment ENABLE ROW LEVEL SECURITY;'
    );
    expect(MIG).toContain(
      'REVOKE ALL ON TABLE public.ca_engine_release_containment FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(MIG).toContain(
      'GRANT SELECT ON TABLE public.ca_engine_release_containment TO service_role;'
    );
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_record_engine_deploy_containment(text, text[]) FROM PUBLIC, anon, authenticated;'
    );
  });

  it('accepts only earlier unshipped attempts from the 48 h before the shipped receipt', () => {
    expect(MIG).toContain('WHERE target_sha = p_target_sha AND shipped');
    expect(MIG).toContain('AND NOT a.shipped');
    expect(MIG).toContain('AND a.at < v_row.at');
    expect(MIG).toContain("AND a.at >= v_row.at - interval '48 hours'");
  });

  it('counts a contained failed attempt as superseded, from the exact preimage only', () => {
    expect(MIG).toContain("IF md5(v) IS DISTINCT FROM 'e6e191c11b0057f41c3b9f6e1b673e6a' THEN");
    expect(MIG).toContain('OR (y.at > x.at AND EXISTS (');
    expect(MIG).toContain('WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha');
    expect(MIG).toMatch(
      /^-- @live-proof: md5\(pg_get_functiondef\('public\.fn_sp_daily_metrics_compute\(date\)'/m
    );
  });

  it('records containment after the receipt, for shipped releases, without ever failing one', () => {
    const step = WORKFLOW.slice(
      WORKFLOW.indexOf('- name: Record which failed attempts this shipped release contains')
    );
    expect(WORKFLOW.indexOf('- name: Record append-only deployment receipt')).toBeLessThan(
      WORKFLOW.indexOf('- name: Record which failed attempts this shipped release contains')
    );
    expect(step).toContain("if: always() && needs.deploy.outputs.shipped == 'true'");
    expect(step).toContain('continue-on-error: true');
    expect(step).toContain('timeout-minutes: 1');
    expect(step).toContain('node scripts/ci/record-engine-release-containment.mjs');
    expect(RECORDER).toContain("'merge-base', '--is-ancestor'");
    expect(RECORDER).toContain('public.fn_ca_record_engine_deploy_containment');
  });
});
