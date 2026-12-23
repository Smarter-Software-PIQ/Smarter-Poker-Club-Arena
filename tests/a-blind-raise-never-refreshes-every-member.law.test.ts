import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A blind level is published on every table of an event under the event's
 * exclusive settlement lane. If that write also signals every seated member,
 * a large field stops dealing at each level (Nightly 35K, 2026-12-22).
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const DEFINES =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_publish_member_record_context\(\)[\s\S]*?AS\s+(\$\w*\$)([\s\S]*?)\1/i;

function latestBody(): string {
  let body = '';
  for (const file of readdirSync(DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    if (!sql.includes('fn_publish_member_record_context')) continue;
    const match = DEFINES.exec(sql);
    if (match) body = match[2];
  }
  return body.replace(/--.*$/gm, '').replace(/\s+/g, ' ');
}

describe('LAW: a blind raise never refreshes every member', () => {
  const body = latestBody();

  it('returns before any signal when only a tournament table stakes text changed', () => {
    const guard = body.indexOf(
      "AND (is_now->>'tournament_id' IS NOT NULL OR is_now->'stakes' IS NOT DISTINCT FROM was->'stakes') THEN RETURN NULL"
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf('FROM public.table_seats'));
  });

  it('keeps every other column in the test, and stakes out of it', () => {
    expect(body).toContain(
      "unnest(ARRAY['status','club_id','name','tournament_id','is_deleted']) k WHERE is_now->k IS DISTINCT FROM was->k"
    );
  });
});

/**
 * THE CLASS, NOT ONLY THE CASE. The freeze came from two correct changes: a
 * trigger on public.tables that listed `stakes`, and, months later, a heavier
 * signal behind it. On 2026-12-23 all 31 enabled update triggers on
 * public.tables were read on production: that one alone did work per player on
 * a blind raise. A new trigger that a raise fires must say why its cost does
 * not grow with the field:
 *   -- @blind-raise-cost: <trigger name> <why it is constant per table>
 */
const AUDITED_THROUGH = '20261223023741';
const RAISED = /\b(small_blind|big_blind|ante|stakes)\b/i;

export function raiseTriggersWithoutACost(sql: string): string[] {
  const code = sql.replace(/--.*$/gm, '');
  const out: string[] = [];
  const create =
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+"?(\w+)"?\s+(BEFORE|AFTER)\s+([\s\S]*?)\s+ON\s+(?:public\.)?"?tables"?\s/gi;
  for (const [, name, , events] of code.matchAll(create)) {
    const update =
      /\bUPDATE\b(?:\s+OF\s+([\w\s,"]+?))?(?=\s+OR\s+(?:INSERT|DELETE|TRUNCATE)\b|\s*$)/i.exec(
        events
      );
    if (!update || (update[1] && !RAISED.test(update[1]))) continue;
    if (!new RegExp(`^--\\s*@blind-raise-cost:\\s*${name}\\s+\\S.{15,}`, 'm').test(sql))
      out.push(name);
  }
  return out;
}

describe('LAW: nothing new rides on a blind raise unseen', () => {
  it('every later migration states the cost of a trigger a raise fires', () => {
    const missing = readdirSync(DIR)
      .filter((name) => /^\d{14}_.*\.sql$/.test(name) && name.slice(0, 14) > AUDITED_THROUGH)
      .flatMap((name) =>
        raiseTriggersWithoutACost(readFileSync(join(DIR, name), 'utf8')).map((t) => `${name}: ${t}`)
      );
    expect(missing).toEqual([]);
  });

  it('reads the shapes a trigger is written in', () => {
    const on = 'FOR EACH ROW EXECUTE FUNCTION public.f();';
    const found = (sql: string) => raiseTriggersWithoutACost(sql);
    expect(found(`CREATE TRIGGER a AFTER UPDATE ON public.tables ${on}`)).toEqual(['a']);
    expect(
      found(`CREATE TRIGGER b AFTER INSERT OR UPDATE OF name, stakes ON tables ${on}`)
    ).toEqual(['b']);
    expect(
      found(
        `CREATE OR REPLACE TRIGGER c BEFORE UPDATE OF big_blind OR DELETE ON public.tables ${on}`
      )
    ).toEqual(['c']);
    expect(
      found(`CREATE TRIGGER d AFTER UPDATE OF status, club_id ON public.tables ${on}`)
    ).toEqual([]);
    expect(found(`CREATE TRIGGER e AFTER INSERT ON public.tables ${on}`)).toEqual([]);
    expect(found(`CREATE TRIGGER f AFTER UPDATE ON public.table_seats ${on}`)).toEqual([]);
    expect(
      found(
        `-- @blind-raise-cost: a one indexed read per table, no member rows\nCREATE TRIGGER a AFTER UPDATE ON public.tables ${on}`
      )
    ).toEqual([]);
  });
});
