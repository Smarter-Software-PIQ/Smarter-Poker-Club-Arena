/**
 * A CRITICAL PAGE CLOSES WHEN ITS CONDITION ENDS (2026-12-24).
 *
 * fn_sp_critical_scan raised ten kinds of page and closed two. On 2026-12-24
 * three were still firing for conditions that had ended weeks before. A kind of
 * page is either closed by the scan or named below as one a person closes, so a
 * new kind cannot be added without deciding which.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
const FIX = '20261224222558_a_critical_page_closes_when_its_condition_ends.sql';
const MARK = 'A PAGE CLOSES WHEN ITS CONDITION ENDS (20261224)';
const fix = readFileSync(`${DIR}/${FIX}`, 'utf8');
const step = fix.slice(fix.indexOf('$n$'), fix.lastIndexOf('$n$'));

/** Facts for a person: a scan cannot tell that they are over. */
const CLOSED_BY_A_PERSON = ['ledger', 'dispute'];
/** Closed by their own earlier steps in the same function. */
const CLOSED_BEFORE = ['stuck', 'vip_unsettled'];

describe('a critical page closes when its condition ends', () => {
  it('every kind of page the scan raises has an end', () => {
    // The kinds as raised: the key prefixes of the newest full definition and
    // of every later edit of it.
    const kinds = new Set<string>();
    for (const n of readdirSync(DIR).filter((f) => f.endsWith('.sql'))) {
      const sql = readFileSync(`${DIR}/${n}`, 'utf8');
      if (!sql.includes('fn_sp_critical_scan')) continue;
      for (const m of sql.matchAll(/SELECT '{1,2}([a-z_]+):'{1,2} \|\|/g)) kinds.add(m[1]);
    }
    expect(kinds.size).toBeGreaterThanOrEqual(8);
    const closed = [...step.matchAll(/WHEN '([a-z_]+)' THEN/g)].map((m) => m[1]);
    const known = new Set([...closed, ...CLOSED_BEFORE, ...CLOSED_BY_A_PERSON]);
    expect([...kinds].filter((k) => !known.has(k))).toEqual([]);
  });

  it('a condition that still holds, or cannot be read, stays firing', () => {
    expect(step).toMatch(/WHERE e\.id = x\.id AND e\.status = 'firing' AND x\.why IS NOT NULL/);
    expect(step).not.toMatch(/\bELSE\b/);
    // A supply read taken before the page, or one with no figure, proves nothing.
    expect(step).toMatch(/s\.taken_at > o\.received_at AND abs\(s\.unexplained\) </);
    // The status this table really uses for a finished event.
    expect(step).toMatch(/s\.processing_status = 'done'/);
  });

  it('no later full rewrite of the scan drops the step', () => {
    for (const n of readdirSync(DIR).filter((f) => f > FIX && f.endsWith('.sql'))) {
      const sql = readFileSync(`${DIR}/${n}`, 'utf8');
      if (/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_critical_scan\s*\(/i.test(sql))
        expect(sql, n).toContain(MARK);
    }
  });

  it('a Stripe delivery that never answered is paged, and no later rewrite forgets it', () => {
    const PAGED = 'A DELIVERY THAT NEVER ANSWERED IS PAGED TOO (20261226)';
    const added = '20261226075418_a_stripe_delivery_that_never_answered_is_paged.sql';
    const sql = readFileSync(`${DIR}/${added}`, 'utf8');
    // A killed handler leaves 'processing'; one failure Stripe never sent again, 'retrying'.
    expect(sql).toMatch(
      /processing_status = 'processing' AND COALESCE\(locked_at, processed_at\) </
    );
    expect(sql).toMatch(
      /processing_status IN \('retrying','deferred'\) AND COALESCE\(last_failed_at/
    );
    for (const n of readdirSync(DIR).filter((f) => f > added && f.endsWith('.sql'))) {
      const later = readFileSync(`${DIR}/${n}`, 'utf8');
      if (/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_critical_scan\s*\(/i.test(later))
        expect(later, n).toContain(PAGED);
    }
  });
});
