/**
 * THE OWNER PAGE ROUTE HEARS ONLY MONEY (owner decision, Dan, 2026-12-10
 * 01:25 Chicago: "NARROW").
 *
 * 20261210073140 narrowed the Reliability Controller's outbox to money, but
 * the trigger zz_a_real_alert_reaches_the_owner on operational_alert_events
 * (public.fn_ca_a_real_alert_reaches_the_owner) kept paging the owner's
 * phone for seven non-money kinds. On 2026-12-10 17:20 UTC it sent him
 * "Merged Migration Not Installed". Migration 20261211040738 holds every
 * non-money kind in the store and pages only 'money'.
 *
 * This law reads the NEWEST migration that changes the trigger function, so
 * a later edit that drops the gate fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261211040738_the_owner_page_route_hears_only_money.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();

function strip(sql: string): string {
  return sql.replace(/^\s*--[^\n]*$/gm, '');
}

const touching = files.filter((f) => {
  const sql = strip(readFileSync(join(DIR, f), 'utf8'));
  return (
    /fn_ca_a_real_alert_reaches_the_owner/.test(sql) &&
    /EXECUTE|CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_a_real_alert_reaches_the_owner/i.test(
      sql
    )
  );
});
const newest = touching[touching.length - 1];
const newestSql = readFileSync(join(DIR, newest), 'utf8');

describe('the owner page route hears only money', () => {
  it('the newest change to the owner page trigger carries the money gate', () => {
    expect(newest).toBe(ROOT);
    const code = strip(newestSql);
    expect(code).toContain("IF v_kind IS DISTINCT FROM ''money'' THEN");
    // The gate sits right after classification, before any page can be raised.
    expect(code.indexOf('IF v_kind IS NULL THEN RETURN NULL; END IF;')).toBeLessThan(
      code.indexOf("IF v_kind IS DISTINCT FROM ''money'' THEN")
    );
    // A held kind is recorded, not dropped.
    expect(code).toContain('SET last_firing_at = v_now, held_since_page = held_since_page + 1');
  });

  it('is one transaction, pinned to the live body it patches, with a live proof', () => {
    expect(newestSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(newestSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(newestSql).toMatch(/^-- @live-proof: /m);
    expect(newestSql).toContain("'31a18e6e47117c5dabaa59a04a40f13e'");
    for (const c of ['PREIMAGE_CHANGED', 'ANCHOR', 'RESULT'])
      expect(newestSql).toContain('OWNER_PAGE_MONEY_ONLY_' + c);
    expect(newestSql).not.toMatch(/[–—]/);
  });

  it('never adds another direct owner page outside the money gate', () => {
    // No later migration may raise a personal notification from this trigger
    // for a non-money kind; the only raise stays inside the function body
    // the gate protects.
    for (const f of files.filter((x) => x > ROOT)) {
      const sql = strip(readFileSync(join(DIR, f), 'utf8'));
      if (!/fn_ca_a_real_alert_reaches_the_owner/.test(sql)) continue;
      expect(sql, f).toContain("IF v_kind IS DISTINCT FROM ''money'' THEN");
    }
  });
});
