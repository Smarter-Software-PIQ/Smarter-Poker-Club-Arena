import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Why this exists (2026-12-16): migration 20261215063240 rewrote the two cashier
// read policies and left scripts/verification-harness/cashier-release-contract.sql
// demanding the old form. The contract only runs after publication, so every
// production verification went red on a correct database and hid the checks
// behind it. The same thing had already been repaired by hand three times
// (2026-10-21 and twice on 2026-11-15). The contract is read here, before merge:
// a migration that redefines anything the contract pins must be named in it.

const CONTRACT = 'scripts/verification-harness/cashier-release-contract.sql';
const MIGRATIONS = 'supabase/migrations';
// Older files are installed history the contract already certifies on production.
const FIRST_GOVERNED_VERSION = '20261201000000';

const stripSqlComments = (sql: string) =>
  sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

export function pinnedByTheContract(contract: string) {
  const policies = new Set([...contract.matchAll(/policyname = '([a-z0-9_]+)'/g)].map((m) => m[1]));
  const triggers = new Set<string>();
  for (const list of contract.matchAll(/tgname\s+IN\s*\(([^)]*)\)/g))
    for (const name of list[1].matchAll(/'([a-z0-9_]+)'/g)) triggers.add(name[1]);
  for (const one of contract.matchAll(/tgname\s*=\s*'([a-z0-9_]+)'/g)) triggers.add(one[1]);
  // Pinned by hash, or (since 2026-12-24) by text the contract looks for in the body.
  const functions = new Set(
    [
      ...contract.matchAll(/'signature',\s*'public\.([a-z0-9_]+)\(/g),
      ...contract.matchAll(/oid\s*=\s*to_regprocedure\('public\.([a-z0-9_]+)\(/g),
    ].map((m) => m[1])
  );
  return { policies, triggers, functions };
}

export function pinsRedefinedBy(sql: string, pins: ReturnType<typeof pinnedByTheContract>) {
  const code = stripSqlComments(sql);
  const hits = new Set<string>();
  for (const m of code.matchAll(
    /\b(?:create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?"?([a-z0-9_]+)"?/gi
  ))
    if (pins.policies.has(m[1])) hits.add(`policy ${m[1]}`);
  for (const m of code.matchAll(
    /\b(?:create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger|drop\s+trigger(?:\s+if\s+exists)?|alter\s+trigger)\s+"?([a-z0-9_]+)"?/gi
  ))
    if (pins.triggers.has(m[1])) hits.add(`trigger ${m[1]}`);
  for (const m of code.matchAll(
    /\b(?:create\s+(?:or\s+replace\s+)?function|alter\s+function|drop\s+function(?:\s+if\s+exists)?)\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi
  ))
    if (pins.functions.has(m[1])) hits.add(`function ${m[1]}`);
  if (/\bexecute\b/i.test(code)) {
    for (const m of code.matchAll(
      /pg_get_functiondef\s*\(\s*'(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi
    ))
      if (pins.functions.has(m[1])) hits.add(`function ${m[1]}`);
  }
  return [...hits].sort();
}

describe('a migration that changes a cashier pin names itself in the contract', () => {
  const contract = readFileSync(CONTRACT, 'utf8');
  const pins = pinnedByTheContract(contract);

  it('the contract still pins policies, triggers and functions this law can read', () => {
    expect(pins.policies.has('cashier_downline_read')).toBe(true);
    expect(pins.policies.has('agents_cashier_scoped_read')).toBe(true);
    expect(pins.triggers.size).toBeGreaterThanOrEqual(7);
    expect(pins.functions.size).toBeGreaterThanOrEqual(80);
    // Pinned by its text, not by a hash: how 20261224141921 went unnoticed.
    expect(pins.functions.has('fn_ca_promo_play_through_on_exit')).toBe(true);
  });

  it('every governed migration that redefines a pinned object is named in the contract', () => {
    const unnamed: string[] = [];
    for (const file of readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      const version = file.slice(0, 14);
      if (!/^\d{14}$/.test(version) || version < FIRST_GOVERNED_VERSION) continue;
      const hits = pinsRedefinedBy(readFileSync(join(MIGRATIONS, file), 'utf8'), pins);
      if (hits.length && !contract.includes(version)) unnamed.push(`${file}: ${hits.join(', ')}`);
    }
    expect(
      unnamed,
      `These migrations redefine objects ${CONTRACT} certifies on production, and the contract does not name them. ` +
        'Update the contract in the same pull request so it certifies the new form (branch on the migration version, ' +
        'as 20261215063240 does), or production verification fails after publication.'
    ).toEqual([]);
  });

  it('reads the redefinitions that have broken the contract before, and ignores comments', () => {
    const sample = {
      policies: new Set(['cashier_downline_read']),
      triggers: new Set(['zz_ca_agent_promo_exit']),
      functions: new Set(['fn_promo_disburse']),
    };
    expect(
      pinsRedefinedBy(
        'ALTER POLICY "cashier_downline_read" ON public.club_members USING (true);',
        sample
      )
    ).toEqual(['policy cashier_downline_read']);
    expect(
      pinsRedefinedBy('drop trigger if exists zz_ca_agent_promo_exit on public.agents;', sample)
    ).toEqual(['trigger zz_ca_agent_promo_exit']);
    expect(
      pinsRedefinedBy(
        'CREATE OR REPLACE FUNCTION public.fn_promo_disburse(p uuid) RETURNS void',
        sample
      )
    ).toEqual(['function fn_promo_disburse']);
    expect(
      pinsRedefinedBy(
        "DO $$ DECLARE d text := pg_get_functiondef('public.fn_promo_disburse(uuid)'::regprocedure); BEGIN EXECUTE d; END $$;",
        sample
      )
    ).toEqual(['function fn_promo_disburse']);
    expect(
      pinsRedefinedBy(
        "SELECT md5(pg_get_functiondef('public.fn_promo_disburse(uuid)'::regprocedure));",
        sample
      )
    ).toEqual([]);
    expect(
      pinsRedefinedBy('-- ALTER POLICY "cashier_downline_read" ON x\nSELECT 1;', sample)
    ).toEqual([]);
    expect(pinsRedefinedBy('CREATE POLICY other_policy ON public.t USING (true);', sample)).toEqual(
      []
    );
  });
});
