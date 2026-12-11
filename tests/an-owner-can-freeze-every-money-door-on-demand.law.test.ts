/**
 * ===========================================================================
 *  LAW: AN OWNER CAN FREEZE EVERY MONEY AND SEAT DOOR ON DEMAND, AND NOBODY
 *       ELSE CAN
 * ===========================================================================
 *
 * WHAT WAS MISSING (2026-12-11, security programme lane X2). fn_platform_frozen()
 * is the one predicate every money and seat guard reads (the zz_freeze_guard
 * triggers, the entry doors, retained hand resumption), but it was true only
 * inside a scheduled maintenance break or a certified release boundary. In a
 * security incident there was no way to turn it on.
 *
 * THE FIX (20261211141935): ca_emergency_money_freeze, an owner-only open and
 * clear, and fn_platform_frozen() = production's body OR an open freeze.
 * Behaviour (owner, admin, player, anon, service role, the guard trigger, a
 * definer money door, the second install, and step B's session sign-out) is
 * proved on a real PostgreSQL against production's own function bodies by
 * tests/sql/emergency-money-freeze-2026-12-11/run.sh.
 *
 * HOW IT IS PINNED: the migration keeps every clause of production's body,
 * adds the emergency clause, keeps the owner check, keeps the open and clear
 * functions away from anon, and EVERY LATER migration that redefines
 * fn_platform_frozen must keep the emergency clause. The incident runbook
 * names the functions it tells an owner to run.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const OURS = '20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand.sql';
const sql = readFileSync(resolve(DIR, OURS), 'utf8');
const code = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');
const body = (s: string, name: string): string[] => {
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

describe('the owner emergency money freeze', () => {
  const src = code(sql);

  it('is one transaction with short lock and statement budgets, and touches no hot table lock', () => {
    expect(src.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(src.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(src).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(src).not.toMatch(
      /ALTER TABLE public\.(clubs|tables|hand_history|club_members|table_seats)\b/i
    );
    expect(src).not.toMatch(/LOCK TABLE/i);
  });

  it("keeps every clause of production's fn_platform_frozen and adds the open freeze", () => {
    const [pf] = body(src, 'fn_platform_frozen');
    const b = squash(pf);
    for (const clause of [
      'FROM public.engine_maintenance_break b WHERE b.enforce_freeze',
      "b.phase = 'last_hand'",
      "b.phase = 'counting_down'",
      "b.break_ends_at < b.announced_at + INTERVAL '15 minutes'",
      'public.fn_active_maintenance_release_boundary() > clock_timestamp()',
      'OR public.fn_ca_emergency_money_freeze_active()',
    ]) {
      expect(b).toContain(clause);
    }
    // Same signature, language and search_path, so every trigger keeps calling it.
    expect(b).toMatch(/RETURNS boolean LANGUAGE sql SET search_path TO 'public', 'pg_temp'/);
  });

  it('opens and clears only for an owner (profiles.role god) or a trusted database actor', () => {
    const [caller] = body(src, 'fn_ca_emergency_money_freeze_caller');
    expect(squash(caller)).toContain("p.id = v_uid AND p.role = 'god'");
    expect(squash(caller)).not.toMatch(/'admin'|is_admin/);
    for (const fn of ['fn_ca_emergency_money_freeze_open', 'fn_ca_emergency_money_freeze_clear']) {
      const [b] = body(src, fn);
      expect(squash(b)).toContain('public.fn_ca_emergency_money_freeze_caller()');
      expect(squash(b)).toContain("'not_owner'");
      expect(squash(b)).toContain("'reason_too_short'");
      expect(squash(b)).toContain("'critical', 'ca_emergency_money_freeze'");
      expect(src).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\(text\\) FROM PUBLIC, anon;`)
      );
      expect(src).not.toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\(text\\) TO[^;]*\\banon\\b`)
      );
    }
    expect(src).toMatch(
      /REVOKE ALL ON public\.ca_emergency_money_freeze FROM PUBLIC, anon, authenticated, service_role;/
    );
    expect(src).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(src).toMatch(
      /ON public\.ca_emergency_money_freeze \(\(true\)\) WHERE cleared_at IS NULL/
    );
  });

  it('every later migration that redefines fn_platform_frozen keeps the emergency clause', () => {
    const later = readdirSync(DIR)
      .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > OURS)
      .sort();
    for (const f of later) {
      for (const b of body(code(readFileSync(resolve(DIR, f), 'utf8')), 'fn_platform_frozen')) {
        expect(squash(b), f).toContain('fn_ca_emergency_money_freeze_active()');
      }
    }
  });

  it('the incident runbook names the functions it tells an owner to run, and the native proof exists', () => {
    const runbook = readFileSync(
      resolve(process.cwd(), 'docs/security/INCIDENT-RUNBOOK.md'),
      'utf8'
    );
    for (const s of [
      'fn_ca_emergency_money_freeze_open',
      'fn_ca_emergency_money_freeze_clear',
      'DELETE FROM auth.sessions',
      'tests/sql/emergency-money-freeze-2026-12-11/run.sh',
      '/api/emergency/money-freeze',
    ]) {
      expect(runbook).toContain(s);
    }
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/emergency-money-freeze-2026-12-11/run.sh'),
      'utf8'
    );
    expect(run).toContain(OURS);
    expect(run).toContain('DELETE FROM auth.sessions');
  });
});
