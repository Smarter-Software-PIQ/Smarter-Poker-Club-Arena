/**
 * SECURITY BACKLOG 2026-12-11 (security swarm lane X3).
 *
 * 20261211141644 carries the database half of four backlog items:
 *   1. bankroll files go to a PRIVATE bucket (`bankroll-private`) whose four
 *      rules let an account touch only objects under its own id;
 *   2. messenger_media takes the phone video/photo types the Messenger
 *      composer accepts, and stays private;
 *   3. Commander cage staff (cashier, dual-rate) have their own
 *      second-factor row, `commander_cashier`, installed OFF;
 *   4. the BBJ switch and union invoice issue, written by World Hub with the
 *      service role, go through functions that take the verified actor and
 *      write the change and its audit_trail row in one transaction, callable
 *      by service_role only.
 *
 * Behaviour is proved on a real PostgreSQL by
 * tests/sql/security-backlog-2026-12-11/run.sh (10 browser-role cases before
 * and after, plus the service-role checks in verify.sql). This law keeps a
 * later migration from making the bucket public, opening a stranger's folder,
 * turning the cashier row on by default or granting the actor functions to a
 * browser role.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const LAW = '20261211141644_private_bankroll_files_messenger_types_cashier_second_factor.sql';
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const squash = (s: string) => s.replace(/\s+/g, ' ');
const later = () => readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > LAW).sort();
const OWN = "(storage.foldername(name))[1] = (SELECT auth.uid())::text";

describe('security backlog 2026-12-11', () => {
  const sql = squash(code(read(LAW)));

  it('bankroll-private is a private bucket', () => {
    expect(sql).toMatch(/VALUES \('bankroll-private', 'bankroll-private', false,/);
    expect(sql).toMatch(/ON CONFLICT \(id\) DO UPDATE SET public = false/);
  });

  it('every bankroll-private rule names the caller own folder', () => {
    for (const p of ['bankroll_private_owner_read', 'bankroll_private_owner_insert', 'bankroll_private_owner_update', 'bankroll_private_owner_delete']) {
      const start = sql.indexOf(`CREATE POLICY ${p} ON storage.objects`);
      expect(start, p).toBeGreaterThan(-1);
      const body = sql.slice(start, sql.indexOf('$p$', start));
      expect(body, p).toContain("bucket_id = 'bankroll-private'");
      expect(body, p).toContain(OWN);
      expect(body, p).toContain('TO authenticated');
    }
  });

  it('messenger_media gains the phone types and must stay private', () => {
    expect(sql).toContain("'video/quicktime'");
    expect(sql).toContain("'image/heic'");
    expect(sql).toContain("messenger_media must stay private");
  });

  it('the cashier row is installed OFF and only added, never flipped', () => {
    expect(sql).toContain("('commander_cashier', false,");
    expect(sql).toContain('ON CONFLICT (scope) DO NOTHING');
    expect(sql).not.toMatch(/UPDATE public\.staff_second_factor_policy/);
  });

  it('the actor functions are service_role only and write their audit row', () => {
    for (const fn of ['fn_ca_set_club_bbj_enabled_as(uuid, uuid, boolean)', 'fn_union_issue_weekly_invoices_as(uuid, uuid, timestamptz, timestamptz, boolean)']) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
    expect((sql.match(/INSERT INTO public\.audit_trail/g) || []).length).toBe(2);
    expect((sql.match(/ACTOR_REQUIRED/g) || []).length).toBe(2);
  });

  it('no later migration opens bankroll-private or grants the actor functions to a browser', () => {
    for (const f of later()) {
      const body = squash(code(read(f)));
      expect(body, f).not.toMatch(/UPDATE storage\.buckets SET public = true WHERE id = 'bankroll-private'/);
      expect(body, f).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.fn_(ca_set_club_bbj_enabled_as|union_issue_weekly_invoices_as)[^;]*TO[^;]*(anon|authenticated|PUBLIC)/);
      expect(body, f).not.toMatch(/\('commander_cashier', true,/);
    }
  });

  it('the native proof ships beside it', () => {
    const run = readFileSync(resolve(process.cwd(), 'tests/sql/security-backlog-2026-12-11/run.sh'), 'utf8');
    expect(run).toContain(LAW);
  });
});
