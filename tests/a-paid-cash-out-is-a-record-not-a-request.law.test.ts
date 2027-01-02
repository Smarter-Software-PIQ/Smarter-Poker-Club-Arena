/**
 * LAW: A PAID CASH OUT IS A RECORD, NOT A REQUEST (2027-01-02).
 *
 * 'approved' is the last status a cash out ever has, and completed_at is stamped with it. A function that asks for
 * status IN ('pending', 'approved') to find what is still open therefore finds every cash out ever paid. It kept a club
 * from being closed (fixed December 31, 20261231173108, in that one function), and two days later a member from being
 * removed (the certificate of the 7 AM cycle). This reads every function a later migration writes, so a third cannot be
 * added: whoever names both states together says which approved ones it means, with completed_at.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const SELF = '20270102135841';
const FUNCTION =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:\w+\.)?"?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi;
const BOTH = /\bIN\s*\(\s*'(?:pending'\s*,\s*'approved|approved'\s*,\s*'pending)'\s*[,)]/i;

/** Reads cash outs, asks for both states together, and never asks whether the approved one is finished. */
function faults(sql: string): string[] {
  return [...sql.replace(/--[^\n]*/g, ' ').matchAll(FUNCTION)]
    .filter(
      ([, , , body]) =>
        /\bcashout_requests\b/i.test(body) && BOTH.test(body) && !/\bcompleted_at\b/i.test(body)
    )
    .map(([, name]) => name);
}

describe('a paid cash out is a record, not a request', () => {
  it('no migration from here on counts a paid cash out as an open one', () => {
    const later = readdirSync(DIR).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f >= SELF);
    expect(later.length).toBeGreaterThan(0);
    const found = later.flatMap((f) =>
      faults(readFileSync(resolve(DIR, f), 'utf8')).map((name) => `${f}: ${name}`)
    );
    expect(found, "ask for 'pending', or for 'approved' with completed_at IS NULL").toEqual([]);
  });

  it('would have caught both faults that shipped, and passes the right question', () => {
    const fn = (where: string) =>
      `CREATE OR REPLACE FUNCTION public.f(p uuid) RETURNS int LANGUAGE sql AS $x$ SELECT 1 FROM public.cashout_requests cr WHERE ${where} $x$;`;
    expect(faults(fn("cr.status IN ('pending', 'approved')"))).toEqual(['f']);
    expect(faults(fn("cr.status IN('approved','pending')"))).toEqual(['f']);
    expect(
      faults(fn("cr.status = 'pending' OR (cr.status = 'approved' AND cr.completed_at IS NULL)"))
    ).toEqual([]);
  });
});
