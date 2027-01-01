import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every per-event warning HorseOverlayGuard raises about a guarantee is either
 * closed by CLASS 5B of fn_resolve_settled_financial_alerts or named below as
 * one that must stay open. Alert 466824 (2027-01-01) was the first
 * overlay_cover_short ever raised, and it stayed open after its event was paid
 * because no resolver class had heard of it.
 *
 * Registry: docs/laws.d/tests-a-cover-alert-closes-when-its-event-is-settled.md
 */
const root = resolve(__dirname, '..');
const dir = resolve(root, 'supabase/migrations');
const VERSION = '20270101020930';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');
const sql = read(files.find((f) => f.startsWith(VERSION))!);
const engine = readFileSync(resolve(root, 'server/src/services/HorseOverlayGuard.ts'), 'utf8');

/** Closing this one would make the engine raise it again after every restart. */
const STAYS_OPEN = ['Tournament.guarantee_closed_with_house_money'];

const listsIn = (body: string) =>
  [...body.matchAll(/a\.source IN \(([^)]*HorseOverlayGuard[^)]*)\)/g)].map((m) =>
    [...m[1].matchAll(/'([^']+)'/g)].map((s) => s[1]).sort()
  );

describe('a cover alert closes when its event is settled', () => {
  const raised = [
    ...new Set(
      [...engine.matchAll(/raiseFinancialAlert\(\s*'warning',\s*'([^']+)'/g)].map((m) => m[1])
    ),
  ];
  const closable = raised.filter((s) => !STAYS_OPEN.includes(s)).sort();

  it('both CLASS 5B predicates list every guarantee warning the engine raises', () => {
    expect(closable).toContain('HorseOverlayGuard.overlay_cover_short');
    const lists = listsIn(sql).filter((l) => l.length > 2);
    expect(lists).toHaveLength(2);
    for (const list of lists) expect(list).toEqual(closable);
  });

  it('no later full redefinition of the resolver drops one', () => {
    for (const f of files.filter((name) => name.slice(0, 14) > VERSION)) {
      const body = read(f);
      if (
        !/CREATE OR REPLACE FUNCTION public\.fn_resolve_settled_financial_alerts\s*\(/i.test(body)
      )
        continue;
      const lists = listsIn(body);
      expect(lists, f).toHaveLength(2);
      for (const list of lists) expect(list, f).toEqual(expect.arrayContaining(closable));
    }
  });
});
