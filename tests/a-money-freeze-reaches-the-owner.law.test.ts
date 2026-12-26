import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: A MONEY FREEZE REACHES THE OWNER BY NAME, AND A CLEAR DECIDES WHAT COUNTS (2026-12-25).
 *
 * On 2026-12-23 every chip move stopped for 43 minutes and the owner's bell said "Tables Have
 * Stopped Dealing". After the clear the alarm could not freeze again for 24 hours, and the evidence
 * emptied as its hour slid by.
 *
 * Proven on PostgreSQL 17 by tests/sql/money-tripwire-2026-12-11/run.sh (cases-around-a-freeze.sql).
 */
const code = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
const files = readdirSync('supabase/migrations')
  .filter((name) => name.endsWith('.sql') && name >= '20261226034839')
  .sort()
  .map((name) => code(readFileSync(`supabase/migrations/${name}`, 'utf8')));
/** The body production runs: the last migration to create the function wrote it. */
const newest = (fn: string) => {
  const create = new RegExp(`CREATE (OR REPLACE )?FUNCTION ${fn.replace(/\./g, '\\.')}\\(`);
  const sql = files.filter((text) => create.test(text)).pop()!;
  const start = sql.search(create);
  return sql.slice(start, sql.indexOf('$function$;', start));
};

describe('a money freeze reaches the owner by name', () => {
  const notice = newest('smarter_private.fn_ca_money_owner_notice');
  const words = newest('smarter_private.fn_ca_money_freeze_notices');

  it('is told by the freeze row itself, when it opens and when it ends', () => {
    expect(files.join('\n')).toMatch(
      /CREATE TRIGGER zy_the_owner_is_told_of_a_money_freeze\s+AFTER INSERT OR UPDATE OF cleared_at ON public\.ca_emergency_money_freeze/
    );
    expect(words).toContain("'Money Freeze: Chip Moves Are Stopped'");
    expect(words).toContain("'Money Freeze Ended'");
    expect(words).toContain("'/hub/club-arena/money-freeze'");
  });

  it('goes to the owner account, every senior platform recipient and the owner Messenger', () => {
    expect(notice).toContain("p.role = 'god'");
    expect(notice).toMatch(/r\.scope = 'platform' AND r\.active AND r\.senior/);
    expect(notice).toContain('smarter_private.reliability_owner_conversation()');
  });

  it('cannot block or undo a freeze: short lock waits, and every failure is caught, a cancel too', () => {
    expect(notice).toContain("SET lock_timeout TO '100ms'");
    expect(notice.match(/EXCEPTION WHEN query_canceled THEN RETURN/g)).toHaveLength(3);
    expect(notice.match(/WHEN OTHERS THEN/g)).toHaveLength(3);
    expect(words).toContain('EXCEPTION WHEN query_canceled OR OTHERS THEN');
    expect(notice + words).not.toMatch(/RAISE EXCEPTION|RAISE;/);
  });

  it('does not use a type or a title the platform drops or keeps off the phone', () => {
    // fn_is_platform_operational_alert: type system with one of its titles is never pushed.
    expect(words).toContain("'money_freeze'");
    expect(words).not.toContain("'system'");
  });
});

describe('a clear decides what the money alarm counts', () => {
  const tripwire = newest('public.fn_ca_money_tripwire');

  it('reads outflow from the trip a person cleared, and has no cooldown to be blind in', () => {
    // From the clear on, whatever left during the freeze would never be counted or shown.
    expect(tripwire).toMatch(/SELECT max\(t\.tripped_at\) INTO v_reset/);
    expect(tripwire).toMatch(/WHERE f\.cleared_at <= v_at;/);
    expect(tripwire.match(/l\.created_at >= v_from/g)).toHaveLength(3);
    expect(tripwire).not.toMatch(/cooldown/i);
  });

  it('keeps the evidence of the trip, and the owner reads that copy', () => {
    expect(tripwire).toMatch(
      /freeze_trips \(incident_id, tripped_at, opened, reason, result, evidence\)/
    );
    expect(newest('public.fn_ca_emergency_money_freeze_evidence')).toContain(
      'coalesce(v_trip.evidence,'
    );
    expect(files.join('\n')).not.toMatch(/UPDATE smarter_private\.ca_money_tripwire_freeze_trips/);
  });

  it('a migration that alters what the alarm locks takes the alarm lock first', () => {
    const lock = "SELECT pg_advisory_xact_lock(hashtext('ca-money-tripwire'));";
    for (const sql of files.filter((text) =>
      /ALTER TABLE smarter_private\.ca_money_tripwire_/.test(text)
    ))
      expect(sql.indexOf(lock)).toBeGreaterThan(-1);
    for (const sql of files.filter((text) => text.includes(lock)))
      expect(sql.indexOf(lock)).toBeLessThan(sql.search(/\b(CREATE|ALTER) (TABLE|FUNCTION|OR)/));
  });

  it('the 24 hour line alerts and never freezes', () => {
    expect(tripwire).toContain("'signal', 'outflow_day', 'tier', 'alert'");
    expect(tripwire).toContain(
      "IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'"
    );
    expect(tripwire.match(/fn_ca_emergency_money_freeze_open\(/g)).toHaveLength(1);
    // An operational alert goes to the agents, not to the owner's phone (owner ruling, 2026-10-09).
    expect(tripwire).not.toContain('fn_ca_money_owner_notice(');
  });

  it('its cases run in the shared PostgreSQL proof, before and after', () => {
    const run = readFileSync('tests/sql/money-tripwire-2026-12-11/run.sh', 'utf8');
    expect(run).toContain('-d daroundbefore -v phase=before -f "$HERE/cases-around-a-freeze.sql"');
    expect(run).toContain('-d daround -v phase=after -f "$HERE/cases-around-a-freeze.sql"');
  });
});
