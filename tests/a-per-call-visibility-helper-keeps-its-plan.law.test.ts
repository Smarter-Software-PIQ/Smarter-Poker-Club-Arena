import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 2026-12-18. After two passes on fn_messenger_accounting_threads the largest
 * accounting inbox (4,616 conversations) still cost 14.0 s of database time per
 * World Hub map. The time was planning: public.fn_accounting_correction_is_unverified
 * was LANGUAGE sql with SECURITY DEFINER and SET search_path, which Postgres
 * cannot inline, and a non-inlined SQL function re-plans its query each time a
 * new executor runs it. Called once per invoice from PL/pgSQL
 * (fn_messenger_invoice_visible_to), it re-planned its join on every message:
 * 1.2 ms per call while reading 39 buffers. The same body as PL/pgSQL keeps its
 * plan for the session: 5,588 ms -> 384 ms over 4,545 invoices, 0 differing
 * answers. docs/changelog/2026-12-18-invoice-correction-check-keeps-its-plan.md
 *
 * The law: a messenger or accounting-correction helper that reads a table and
 * that another helper of the family calls from PL/pgSQL is never a SQL function
 * Postgres cannot inline (SECURITY DEFINER or a SET clause), because PL/pgSQL
 * calls it one message or invoice at a time and such a function plans its
 * query on every call. Builders and one-line wrappers plan in microseconds. Helpers
 * used only inside row-level-security policies run inside the policy's own
 * query, which keeps their plan, so they are not bound.
 */
const DIR = resolve(__dirname, '..', 'supabase', 'migrations');
// The schema-only production snapshot of 2026-12-03 21:01 UTC holds every
// definition made before it (the correction check was first defined in an
// accounting component, not a migration); migrations after it overlay it.
const BOOTSTRAP = resolve(__dirname, '..', 'supabase', 'bootstrap', 'pokeriq-20261203.sql');
const AFTER_BOOTSTRAP = '20261203210156';
const FAMILY = /^fn_(messenger|accounting_correction)_[a-z0-9_]+$/;
const CREATE = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi;

type Definition = { file: string; name: string; attributes: string; body: string };

/** Every CREATE FUNCTION in a file, with the attribute text around its body. */
export function definitionsIn(file: string, sql: string): Definition[] {
  const out: Definition[] = [];
  for (const m of sql.matchAll(CREATE)) {
    const start = m.index!;
    const rest = sql.slice(start);
    const as = rest.match(/\bAS\s+(\$[A-Za-z0-9_]*\$)/i);
    if (!as) continue;
    const bodyStart = as.index! + as[0].length;
    const bodyEnd = rest.indexOf(as[1], bodyStart);
    if (bodyEnd < 0) continue;
    const trailerEnd = rest.indexOf(';', bodyEnd + as[1].length);
    const attributes =
      rest.slice(0, as.index!) + ' ' + rest.slice(bodyEnd + as[1].length, trailerEnd < 0 ? undefined : trailerEnd);
    out.push({
      file,
      name: m[1].toLowerCase(),
      attributes: attributes.replace(/--[^\n]*/g, ''),
      body: rest.slice(bodyStart, bodyEnd).replace(/--[^\n]*/g, ''),
    });
  }
  return out;
}

/** A body that reads a table or view has a real plan to build; a jsonb builder or
 * a one-line wrapper around another function plans in microseconds. */
export function readsARelation(body: string): boolean {
  return /\b(FROM|JOIN)\s+(?:[a-z_]+\.)?[a-z_][a-z0-9_]*(?![\w.]|\s*\()/i.test(body);
}

export function cannotInline(attributes: string): boolean {
  const sqlLanguage = /\bLANGUAGE\s+'?sql'?\b/i.test(attributes);
  const definer = /\bSECURITY\s+DEFINER\b/i.test(attributes);
  const setClause = /\)\s*[\s\S]*\bSET\s+[a-z_"]+\s+(TO|=|FROM\s+CURRENT)/i.test(attributes);
  return sqlLanguage && (definer || setClause);
}

const newest = new Map<string, Definition>();
for (const d of definitionsIn('bootstrap/pokeriq-20261203.sql', readFileSync(BOOTSTRAP, 'utf8'))) {
  if (FAMILY.test(d.name)) newest.set(d.name, d);
}
for (const f of readdirSync(DIR)
  .filter((x) => /^\d{14}_.*\.sql$/.test(x) && x.slice(0, 14) > AFTER_BOOTSTRAP)
  .sort()) {
  for (const d of definitionsIn(f, readFileSync(join(DIR, f), 'utf8'))) {
    if (FAMILY.test(d.name)) newest.set(d.name, d);
  }
}

describe('a per-call visibility helper keeps its plan', () => {
  it('reads the helper family from the snapshot and the migrations', () => {
    expect(newest.has('fn_accounting_correction_is_unverified')).toBe(true);
    expect(newest.has('fn_messenger_invoice_visible_to')).toBe(true);
    expect(newest.size).toBeGreaterThan(5);
  });

  it('the correction check is PL/pgSQL from the fix on', () => {
    const d = newest.get('fn_accounting_correction_is_unverified')!;
    expect(d.file >= '20261218141053').toBe(true);
    expect(d.attributes).toMatch(/\bLANGUAGE\s+plpgsql\b/i);
  });

  it('no helper called from PL/pgSQL is a SQL function Postgres cannot inline', () => {
    const plpgsqlBodies = [...newest.values()]
      .filter((d) => /\bLANGUAGE\s+'?plpgsql'?\b/i.test(d.attributes))
      .map((d) => d.body);
    const calledFromPlpgsql = (name: string) =>
      plpgsqlBodies.some((b) => new RegExp(`\\b${name}\\s*\\(`, 'i').test(b));
    expect(calledFromPlpgsql('fn_accounting_correction_is_unverified')).toBe(true);
    const offenders = [...newest.values()]
      .filter((d) => calledFromPlpgsql(d.name) && cannotInline(d.attributes) && readsARelation(d.body))
      .map((d) => `${d.name} (${d.file})`);
    expect(offenders).toEqual([]);
  });

  it('the rewrite proves itself with index reads only', () => {
    // The first probe searched every invoice for a correction ledger row: 200k
    // chip_ledger buffers, 10.7 s, refused at the applier's statement timeout
    // (2026-12-19 01:13 UTC). The sample must come from indexed reads alone.
    const file = readdirSync(DIR).find((f) => f.startsWith('20261218141053_'))!;
    const sql = readFileSync(join(DIR, file), 'utf8');
    const sample = sql.slice(sql.indexOf('WITH sample AS'), sql.indexOf('), answers AS'));
    expect(sample).not.toMatch(/chip_ledger/i);
    expect(sample).toMatch(/LIMIT 100/);
    expect(sample).toMatch(/ORDER BY i\.id DESC LIMIT 400/);
  });

  it('the detector sees the shape that broke', () => {
    const broken = definitionsIn(
      'x.sql',
      `CREATE OR REPLACE FUNCTION public.fn_accounting_correction_is_unverified(p_invoice_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ SELECT true $function$;`
    );
    expect(broken).toHaveLength(1);
    expect(cannotInline(broken[0].attributes)).toBe(true);
    expect(readsARelation('SELECT EXISTS(SELECT 1 FROM public.settlement_invoices i JOIN public.chip_ledger l ON true)')).toBe(true);
    expect(readsARelation(' SELECT * FROM public.fn_messenger_accounting_threads(p_user_id,p_conversation_ids); ')).toBe(false);
    expect(readsARelation(" SELECT jsonb_build_object('a', d.id) ")).toBe(false);
    const inlinable = definitionsIn(
      'y.sql',
      `CREATE FUNCTION public.fn_messenger_x(a int) RETURNS int LANGUAGE sql STABLE AS $$ SELECT a $$;`
    );
    expect(cannotInline(inlinable[0].attributes)).toBe(false);
  });
});
