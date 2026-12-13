/**
 * LAW: public.fn_union_clawback_from_club, public.fn_union_deposit_from_wallet,
 * and public.fn_union_send_to_club_atomic enforce exact-cent scale, 1e9 ceiling,
 * pinned search_path (public, pg_temp) + lock_timeout, deadlock-free
 * union_wallets -> clubs lock ordering, zero autoskip GUC leaks on NOT FOUND,
 * and atomic 100,000 opening-grant floor enforcement inside clubs UPDATE.
 *
 * Why (2026-12-12 audit):
 * - fn_union_clawback_from_club read clubs.chip_treasury WITHOUT FOR UPDATE
 *   and ran UPDATE clubs checking only chip_treasury >= p_amount, allowing
 *   concurrent clawbacks or sends to breach Dan's 100,000 opening-grant floor
 *   (reproduced in native PG17: 110,000 -> 90,000).
 * - fn_union_clawback_from_club returned early on UPDATE NOT FOUND without
 *   clearing app.ledger_autoskip_union_wallets.
 * - All three doors lacked sub-cent (round(p_amount, 2)) and 1e9 ceiling
 *   checks, and pinned bare search_path='public' without pg_temp.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const MIGRATIONS_DIR = resolve(ROOT, 'supabase/migrations');

function newestFunctionBlock(fnSignaturePrefix: string): { file: string; block: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .sort();
  let found: { file: string; block: string } | null = null;
  const escaped = fnSignaturePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${escaped}\\b`, 'i');
  for (const file of files) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
    const m = headerRe.exec(sql);
    if (!m) continue;
    const start = m.index;
    const bodyStart = sql.indexOf('$function$', start);
    if (bodyStart === -1) continue;
    const bodyEnd = sql.indexOf('$function$', bodyStart + '$function$'.length);
    if (bodyEnd === -1) continue;
    found = { file, block: sql.slice(start, bodyEnd) };
  }
  expect(found, `no migration defines ${fnSignaturePrefix}`).not.toBeNull();
  return found!;
}

describe('union clawback and union wallet RPC hardening (20261212223500)', () => {
  it('fn_union_clawback_from_club locks union_wallets -> clubs FOR UPDATE, enforces floor in UPDATE, clears autoskip on NOT FOUND, and checks scale/ceiling/search_path', () => {
    const { file, block } = newestFunctionBlock('public.fn_union_clawback_from_club');
    expect(file >= '20261212223500_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);
    expect(block).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(block).toContain('p_amount <> round(p_amount, 2)');
    expect(block).toContain('p_amount > 1e9');

    const uwLockIdx = block.indexOf(
      'FROM public.union_wallets WHERE union_id = p_union_id FOR UPDATE'
    );
    const clubLockIdx = block.search(
      /FROM public\.clubs[\s\S]*?WHERE id = p_club_id[\s\S]*?FOR UPDATE/
    );
    expect(uwLockIdx, 'must lock union_wallets FOR UPDATE').toBeGreaterThan(-1);
    expect(clubLockIdx, 'must lock clubs FOR UPDATE').toBeGreaterThan(uwLockIdx);

    expect(block).toContain('AND COALESCE(chip_treasury, 0) - p_amount >= v_floor');
    expect(block).toMatch(
      /IF NOT FOUND THEN\s+PERFORM set_config\('app\.ledger_autoskip_union_wallets', '', true\);\s+RETURN jsonb_build_object\('success', false, 'error', 'insufficient club treasury balance'\);/
    );
  });

  it('fn_union_deposit_from_wallet enforces scale, ceiling, live-session gate, union_wallets lock and search_path=public, pg_temp', () => {
    const { file, block } = newestFunctionBlock('public.fn_union_deposit_from_wallet');
    expect(file >= '20261212223500_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);
    expect(block).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(block).toContain('p_amount <> round(p_amount, 2)');
    expect(block).toContain('p_amount > 1e9');
    expect(block).toContain('FROM public.union_wallets WHERE union_id = p_union_id FOR UPDATE');
  });

  it('fn_union_send_to_club_atomic enforces scale, ceiling, clubs FOR UPDATE after union_wallets, and search_path=public, pg_temp', () => {
    const { file, block } = newestFunctionBlock('public.fn_union_send_to_club_atomic');
    expect(file >= '20261212223500_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);
    expect(block).toContain('p_amount <> round(p_amount, 2)');
    expect(block).toContain('p_amount > 1e9');
    const uwLockIdx = block.search(/FROM public\.union_wallets[\s\S]*?FOR UPDATE/);
    const clubLockIdx = block.indexOf('FROM public.clubs WHERE id = p_club_id FOR UPDATE');
    expect(uwLockIdx).toBeGreaterThan(-1);
    expect(clubLockIdx).toBeGreaterThan(uwLockIdx);
  });

  it('retains the native PG17 proof script and updates cashier-release-contract.sql for 20261212223500', () => {
    const proof = readFileSync(resolve(ROOT, 'tests/sql/union-clawback-hardening/run.sh'), 'utf8');
    expect(proof).toContain('02be058a6b044071d0d71a5cfe66fe71');
    expect(proof).toContain('30f4695ec1e2af229b9548ecf36c2fd7');

    const contract = readFileSync(
      resolve(ROOT, 'scripts/verification-harness/cashier-release-contract.sql'),
      'utf8'
    );
    expect(contract).toContain("WHERE version = '20261212223500'");
    expect(contract).toContain(
      "'union_clawback_hardened_hash', '30f4695ec1e2af229b9548ecf36c2fd7'"
    );
  });
});
