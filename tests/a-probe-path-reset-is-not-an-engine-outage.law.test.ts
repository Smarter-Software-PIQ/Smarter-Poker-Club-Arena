/**
 * A PROBE PATH RESET IS NOT AN ENGINE OUTAGE (2026-12-09).
 *
 * From 10:34 to 12:15 Chicago on 2026-12-09 the outside engine watch, run by
 * pg_cron on the database host in AWS us-west-2, paged EngineUnreachable
 * seventeen times (ca_engine_crash_events 52 to 68). Every failure was
 * "OpenSSL SSL_connect: SSL_ERROR_SYSCALL" after 76 to 98 ms while the same
 * engine instance kept serving. engine-01's Caddy journal was silent, TCP
 * listen overflows were 0, and one round trip from the prober to engine-01 is
 * at least 63 ms (a Caddy-answered OPTIONS takes 251 ms). A reset sent by
 * engine-01 answers the ClientHello at least two round trips (126 ms) after
 * the connect began, so these were produced by the network beside the prober.
 *
 * Migration 20261210053624 makes the probe report what it observed: a
 * TLS-phase reset faster than half of a Caddy-answered reference read is
 * attributed to the prober's path, and while every failure of an episode is
 * such a reset AND the engine's leases are fresh, no outage is declared. Any
 * other failure, or a lease older than 30 seconds, still declares the outage.
 *
 * This law keeps: the attribution is narrow (TLS phase only, no HTTP status,
 * faster than half the reference, false when anything is missing); the
 * blindness depends on fresh leases read on every failed tick; the outage
 * branch, the page and the outcome record are still there; the tick takes the
 * reference read from Caddy alone and keeps the full connection timeouts; and
 * no later migration removes any of it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const FILE = '20261210053624_a_probe_path_reset_is_not_an_engine_outage.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, FILE), 'utf8');
const STEP = 'public.fn_ca_engine_crash_watch_step';
const TICK = 'public.fn_ca_engine_crash_watch_tick';
const NEAR = 'smarter_private.ca_engine_probe_reset_near_prober';

function body(source: string, name: string): string {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('$function$;', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}
const code = (s: string) =>
  s
    .split('\n')
    .filter((l) => !/^\s*--/.test(l))
    .join('\n');
/** The newest migration at or after this one that defines `name`. */
function latest(name: string): string {
  const idx = files.indexOf(FILE);
  expect(idx).toBeGreaterThanOrEqual(0);
  const src = files
    .slice(idx)
    .map((f) => readFileSync(join(DIR, f), 'utf8'))
    .filter((t) => t.includes(`CREATE OR REPLACE FUNCTION ${name}(`))
    .at(-1)!;
  return code(body(src, name));
}

describe('LAW: a probe path reset is not an engine outage', () => {
  it('is one transaction with a live proof of the attribution and the grants', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    const proof = /^-- @live-proof: (.*)$/m.exec(sql)![1];
    expect(proof).toContain(`${NEAR}(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL`);
    expect(proof).toContain("'probe_path_blind'");
    expect(proof).toContain("'path_rtt_sample_ms'");
    expect(proof).toContain("'ca_engine_crash_record_outcome'");
    // The December 9 failures are attributed; a server-speed reset and a
    // refused connection are not.
    expect(proof).toContain("engine.smarter.poker:443', 80, 251)");
    expect(proof).toContain(
      "NOT smarter_private.ca_engine_probe_reset_near_prober(NULL, 'OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to engine.smarter.poker:443', 160, 251)"
    );
    expect(proof).toContain('Connection refused');
  });

  it('attributes only a TLS-phase reset with no HTTP status faster than half the reference', () => {
    const fn = code(body(sql, NEAR));
    expect(fn).toContain('IMMUTABLE');
    expect(fn).toContain('p_http_status IS NULL');
    // strpos, not LIKE: a LIKE underscore matches any character, so
    // '%SSL_connect%' also matched 'SSL connection timeout' (caught by the
    // migration's own probe on production's schema, 2026-12-10).
    expect(fn).toContain("strpos(p_error, 'SSL_connect') > 0");
    expect(fn).not.toMatch(/p_error\s+I?LIKE\s+'%SSL_connect%'/);
    expect(fn).toContain("p_error NOT ILIKE '%certificate%'");
    expect(fn).toContain('p_path_rtt_ref_ms > 0');
    expect(fn).toContain('p_elapsed_ms < p_path_rtt_ref_ms / 2.0');
    expect(fn).toMatch(/SELECT coalesce\([\s\S]*, false\)/);
  });

  it('the step declares no outage only while every failure is near-prober and the leases are fresh', () => {
    const step = latest(STEP);
    expect(step).toContain(`${NEAR}(v_status, p_probe->>'error'`);
    expect(step).toContain("st.path_rtt_sampled_at > p_now - interval '2 hours'");
    // Two unattributed failures in a row end the blindness for the episode.
    expect(step).toContain('WHEN st.down_far_streak >= 2 THEN false');
    expect(step).toContain('WHEN st.down_near_prober IS FALSE THEN false');
    // The lease heartbeat is read on every failed tick, before the decision.
    const hb = step.indexOf('FROM public.engine_table_leases l');
    const decide = step.indexOf(
      'IF st.down_event_id IS NULL AND st.down_failures >= 2 AND v_down_s >= 25 THEN'
    );
    expect(hb).toBeGreaterThan(0);
    expect(decide).toBeGreaterThan(hb);
    const blind = step.indexOf(
      'ELSIF st.down_near_prober IS TRUE AND v_hb >= 0 AND v_hb < 30 THEN'
    );
    const outage = step.indexOf(
      'INSERT INTO smarter_private.ca_engine_crash_events\n        (watch_key, kind, detected_at, stopped_at, crashed_instance'
    );
    expect(blind).toBeGreaterThan(decide);
    expect(outage).toBeGreaterThan(blind);
    expect(step).toContain("'probe_path_blind'");
    // The page and the recorded outcome are untouched.
    expect(step).toContain(
      "CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineUnreachable' END"
    );
    expect(step).toContain('smarter_private.ca_engine_crash_record_outcome(');
    expect(step).toContain("'same_instance_kept_serving'");
    // The blind episode is kept on recovery.
    expect(step).toContain('INSERT INTO smarter_private.ca_engine_probe_path_events');
  });

  it('the tick takes the reference from a Caddy-answered OPTIONS and keeps the full timeouts', () => {
    const tick = latest(TICK);
    expect(tick).toContain("'OPTIONS', 'https://engine.smarter.poker/health'");
    expect(tick).toContain("interval '5 minutes'");
    expect(tick).toContain('v_rtt_status BETWEEN 200 AND 299');
    expect(tick).toContain("'path_rtt_sample_ms', v_rtt_ms");
    expect(tick).toContain("'elapsed_ms', v_elapsed_ms");
    expect(tick).toContain('CURLOPT_CONNECTTIMEOUT');
    expect(tick).toContain('CURLOPT_TIMEOUT_MS');
    expect(tick).toContain("current_setting('http.timeout_msec', true)");
    // A failed reference read never turns a healthy read into a failure.
    expect(tick).toMatch(/EXCEPTION WHEN OTHERS THEN\s+v_rtt_ms := NULL;/);
  });

  it('the blind episode record is append-only and private', () => {
    expect(sql).toContain(
      'CREATE TABLE IF NOT EXISTS smarter_private.ca_engine_probe_path_events ('
    );
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_probe_path_events');
    expect(sql).toContain(
      'REVOKE ALL ON smarter_private.ca_engine_probe_path_events FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).not.toMatch(/REFERENCES\s/);
  });

  it('no later migration drops the attribution or redefines the step without the lease guard', () => {
    const index = files.indexOf(FILE);
    for (const f of files.slice(index + 1)) {
      const later = code(readFileSync(join(DIR, f), 'utf8'));
      expect(later, f).not.toMatch(
        /DROP\s+(TABLE|FUNCTION|TRIGGER)\s+(IF\s+EXISTS\s+)?[^;]*ca_engine_probe_(path_events|reset_near_prober)/i
      );
      expect(later, f).not.toMatch(/DISABLE\s+TRIGGER\s+[^;]*ca_engine_probe_path_events/i);
      if (later.includes(`CREATE OR REPLACE FUNCTION ${STEP}(`)) {
        expect(later, `${f} redefines the watch step without the lease guard`).toContain(
          'ELSIF st.down_near_prober IS TRUE AND v_hb >= 0 AND v_hb < 30 THEN'
        );
        expect(later, f).toContain(`${NEAR}(`);
      }
    }
  });
});
