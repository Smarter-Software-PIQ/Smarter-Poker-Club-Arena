/**
 * A PER-MESSAGE VISIBILITY HELPER KEEPS ITS PLAN (2026-12-17).
 *
 * The Messages inbox (fn_messenger_accounting_threads) checks visibility two to
 * three times per message through fn_messenger_message_visible_to ->
 * fn_messenger_invoice_visible_to -> fn_accounting_correction_is_unverified.
 * A public helper that is LANGUAGE sql with SECURITY DEFINER or a SET clause can
 * never be inlined and keeps no plan between its caller's executions, so its
 * body is parsed and planned again on every call. For
 * fn_accounting_correction_is_unverified that cost ~1 ms per call (planning
 * chip_ledger) and made the owner's inbox take 1.87 s. Migration 20261217162105
 * moved it to plpgsql (plan cached per session). This law keeps every helper
 * the chain calls in a form that keeps its plan.
 */
import { describe, it, expect } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const CHAIN_ROOTS = [
  'fn_messenger_accounting_threads',
  'fn_messenger_message_visible_to',
  'fn_messenger_invoice_visible_to',
  'fn_accounting_correction_legacy_identity',
];
const LAW = '20261217162105_the_accounting_correction_check_keeps_its_plan.sql';

interface Def {
  file: string;
  text: string;
}

/** The newest CREATE OR REPLACE FUNCTION public.<fn>( ... up to its closing dollar tag. */
const newestDef = (fn: string): Def | null => {
  const files = migrationCorpus().filter((m) => m.sql.includes(`FUNCTION public.${fn}(`));
  for (const m of [...files].reverse()) {
    const start = m.sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
    if (start < 0) continue;
    const rest = m.sql.slice(start);
    const tag = /AS\s+(\$[A-Za-z_]*\$)/.exec(rest);
    if (!tag) continue;
    const bodyStart = rest.indexOf(tag[1], tag.index) + tag[1].length;
    const bodyEnd = rest.indexOf(tag[1], bodyStart);
    if (bodyEnd < 0) continue;
    return { file: m.name, text: rest.slice(0, bodyEnd + tag[1].length) };
  }
  return null;
};

const header = (d: Def): string => d.text.slice(0, d.text.search(/AS\s+\$[A-Za-z_]*\$/));
const isSql = (d: Def): boolean => /LANGUAGE\s+sql\b/i.test(header(d));
const keepsNoPlan = (d: Def): boolean =>
  isSql(d) && (/SECURITY\s+DEFINER/i.test(header(d)) || /\bSET\s+\w+/i.test(header(d)));

const callees = (d: Def): string[] => [
  ...new Set([...d.text.matchAll(/public\.(fn_[a-z0-9_]+)\s*\(/g)].map((m) => m[1])),
];

describe('a per-message visibility helper keeps its plan', () => {
  it('the repair migration is in the corpus', () => {
    expect(migrationCorpus().some((m) => m.name === LAW)).toBe(true);
  });

  it('fn_accounting_correction_is_unverified is plpgsql', () => {
    const d = newestDef('fn_accounting_correction_is_unverified');
    expect(d?.file).toBe(LAW);
    expect(isSql(d!)).toBe(false);
  });

  it('no helper called from the visibility chain is a planless SQL function', () => {
    const offenders: string[] = [];
    const seen = new Set<string>();
    const queue = [...CHAIN_ROOTS];
    while (queue.length) {
      const fn = queue.shift()!;
      if (seen.has(fn)) continue;
      seen.add(fn);
      const d = newestDef(fn);
      if (!d) continue;
      if (!CHAIN_ROOTS.includes(fn) && keepsNoPlan(d)) offenders.push(`${fn} (${d.file})`);
      // Walk one level beyond the roots: the helpers they call per message.
      if (CHAIN_ROOTS.includes(fn)) queue.push(...callees(d));
    }
    expect(seen.size).toBeGreaterThan(CHAIN_ROOTS.length);
    expect(
      offenders,
      'These helpers run once per message inside the inbox visibility chain but are LANGUAGE sql with ' +
        'SECURITY DEFINER or SET, so they are re-planned on every call. Write them in plpgsql.'
    ).toEqual([]);
  });

  it('recognises the shape it forbids', () => {
    const bad: Def = {
      file: 'x',
      text: "CREATE OR REPLACE FUNCTION public.fn_x(a uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$ SELECT true $function$",
    };
    const ok: Def = {
      file: 'x',
      text: "CREATE OR REPLACE FUNCTION public.fn_x(a uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$ BEGIN RETURN true; END $function$",
    };
    expect(keepsNoPlan(bad)).toBe(true);
    expect(keepsNoPlan(ok)).toBe(false);
  });
});
