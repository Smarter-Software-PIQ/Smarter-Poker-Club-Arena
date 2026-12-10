/**
 * THE ENGINE WATCH NAMES A PUBLIC DNS FAILURE (2026-12-10).
 *
 * On 2026-12-09 the smarter.poker registration expired and the registrar
 * moved it to parking nameservers. The outside engine watch failed its
 * HTTPS read of engine.smarter.poker/health in seventeen episodes
 * (ca_engine_crash_events 52 to 68) while the same engine instance kept
 * serving, and every alert said the failing component was unknown.
 * Migration 20261210052723 makes a failed read also read the public
 * delegation through an outside resolver, so an alert names a DNS or
 * registration failure when that is what happened.
 *
 * This law keeps that from silently regressing: the reading is bounded and
 * only taken on a failed read, the expected delegation is the Vercel pair,
 * the step records the verdict and names the cause, and no later migration
 * redefines the tick or step without the reading.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261210052723_the_engine_watch_names_a_public_dns_failure.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, ROOT), 'utf8');
const TICK = 'public.fn_ca_engine_crash_watch_tick';
const STEP = 'public.fn_ca_engine_crash_watch_step';
const READING = 'smarter_private.ca_engine_public_dns_reading';
const CALL = `${READING}(v_connect_option, v_total_option)`;

function body(source: string, name: string): string {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('$function$;', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('LAW: the engine watch names a public DNS failure', () => {
  it('is one transaction with a live proof, pinned to the production bodies it edits', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toContain("IS DISTINCT FROM '9bbd2e775c056db1e4e52a85d0ed5612' THEN");
    expect(sql).toContain("IS DISTINCT FROM 'e9fe054134dfebe9dd647ffb30599df1' THEN");
    expect(sql).toContain(`-- @probe-for: ${STEP}`);
  });

  it('reads the delegation through an outside resolver, bounded, and judges it against the Vercel pair', () => {
    const reading = body(sql, READING);
    expect(reading).toContain("ARRAY['ns1.vercel-dns.com', 'ns2.vercel-dns.com']");
    expect(reading).toContain('https://dns.google/resolve?name=smarter.poker&type=NS');
    expect(reading).toContain('https://dns.google/resolve?name=engine.smarter.poker&type=A');
    expect(reading).toContain("THEN '1500' ELSE '2' END");
    expect(reading).toContain("WHEN v_ns IS NULL THEN 'unknown'");
    expect(reading).toContain("WHEN v_ns = c_expected_ns THEN 'expected'");
    expect(reading).toContain("ELSE 'changed' END");
    // A resolver failure is a verdict of unknown, never a failed tick; a cancel still propagates.
    expect(reading).toContain('WHEN query_canceled OR assert_failure THEN RAISE;');
    expect(reading).toContain("'delegation', 'unknown'");
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION ${READING}(text, text) FROM PUBLIC, anon, authenticated;`
    );
  });

  it('the tick reads DNS only when the health read failed, and hands it to the step', () => {
    const tick = body(sql, TICK);
    expect(tick.split(CALL).length - 1).toBe(2);
    expect(tick).toContain('IF v_status IS DISTINCT FROM 200 THEN');
    expect(tick).toContain("'elapsed_ms', v_elapsed_ms, 'dns', v_dns));");
    // The tick keeps its timeouts and its restore of the shared curl options.
    expect(tick).toContain("SET statement_timeout TO '12s'");
    expect(tick).toContain('PERFORM extensions.http_reset_curlopt();');
  });

  it('the step records the verdict on every sample and names a moved delegation as the cause', () => {
    const step = body(sql, STEP);
    expect(step).toContain(
      "'dns', p_probe#>>'{dns,delegation}', 'resolved', p_probe#>>'{dns,a,0}'"
    );
    expect(step).toContain(
      "WHEN p_probe#>>'{dns,delegation}' = 'changed' THEN 'public_dns_delegation_changed'"
    );
    expect(step).toContain("'dns', p_probe->'dns',");
    expect(step).toContain("WHEN v_dns_seen = 'changed' THEN 'public_dns_delegation_changed'");
    // The outcome recording that earlier laws require is still there.
    expect(step).toContain('smarter_private.ca_engine_crash_record_outcome(');
    expect(step).toContain("'same_instance_kept_serving'");
  });

  // 20261210053624 merged beside this one and installed second without the
  // reading. 20261210104822 put the reading back over it. That is the only
  // lapse allowed: the restoring file must exist, be later, and carry both.
  const LAPSED: Record<string, string> = {
    '20261210053624_a_probe_path_reset_is_not_an_engine_outage.sql':
      '20261210104822_the_engine_watch_keeps_both_the_dns_reading_and_the_probe_pa.sql',
  };

  it('the one lapse is restored by a later migration that defines both functions with the reading', () => {
    for (const [lapsed, restorer] of Object.entries(LAPSED)) {
      expect(files.indexOf(restorer)).toBeGreaterThan(files.indexOf(lapsed));
      const src = readFileSync(join(DIR, restorer), 'utf8');
      expect(body(src, TICK).split(CALL).length - 1).toBe(2);
      expect(body(src, STEP)).toContain(
        "WHEN v_dns_seen = 'changed' THEN 'public_dns_delegation_changed'"
      );
      expect(body(src, STEP)).toContain("'dns', p_probe->'dns',");
    }
  });

  it('the newest tick and step carry the DNS reading', () => {
    const newest = (name: string) =>
      files
        .map((f) => readFileSync(join(DIR, f), 'utf8'))
        .filter((t) => t.includes(`CREATE OR REPLACE FUNCTION ${name}(`))
        .at(-1)!;
    expect(body(newest(TICK), TICK)).toContain(CALL);
    expect(body(newest(STEP), STEP)).toContain('public_dns_delegation_changed');
  });

  it('no later migration redefines the tick or the step without the DNS reading', () => {
    for (const f of files.slice(files.indexOf(ROOT) + 1)) {
      if (f in LAPSED) continue;
      const later = readFileSync(join(DIR, f), 'utf8');
      if (later.includes(`CREATE OR REPLACE FUNCTION ${TICK}(`)) {
        expect(later, `${f} redefines the tick without the DNS reading`).toContain(CALL);
      }
      if (later.includes(`CREATE OR REPLACE FUNCTION ${STEP}(`)) {
        expect(later, `${f} redefines the step without naming a DNS failure`).toContain(
          'public_dns_delegation_changed'
        );
      }
      expect(later, f).not.toMatch(
        new RegExp(`DROP FUNCTION[^;]*ca_engine_public_dns_reading`, 'i')
      );
    }
  });
});
