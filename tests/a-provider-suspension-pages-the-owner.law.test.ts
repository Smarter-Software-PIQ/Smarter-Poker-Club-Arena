/**
 * A PROVIDER SUSPENSION PAGES THE OWNER (2026-12-18).
 *
 * At 04:50:42 America/Chicago on 2026-12-18 the engine, the client static
 * origin and the Backup host stopped answering in the same minute: the hosting
 * provider had suspended the account for an overdue invoice. Only the owner
 * can pay a provider. Alertmanager and Prometheus run on engine-01 and were
 * down with it; the outside watch on the database host read only the engine
 * and treats 04:00 to 06:00 Chicago as maintenance, so it said nothing until
 * 06:00 and then said "engine". Nothing told the owner the next move was his
 * for 5 hours 28 minutes.
 *
 * Migration 20261218164513 makes the same outside tick read a second,
 * independent provider host, names "both dark at connection level, with a
 * control read that answered" as its own alert after 180 seconds, and pages
 * the owner through the owner page route (kind hosting_account).
 *
 * This law keeps: the tick reads both hosts, the second bounded and only when
 * the engine gave no HTTP answer; the three failure kinds stay apart; the dark
 * verdict needs every blind-prober protection; "could not tell" and a
 * maintenance break page nobody; the threshold and its stated basis; the
 * route, its title and the alert that feeds it; the classification; the
 * runbook section; and no later migration removes any of it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const FILE = '20261218164513_a_provider_suspension_pages_the_owner.sql';
const CLASS_FILE = '20261218164602_provider_hosts_unreachable_is_a_monitoring_self_incident.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, FILE), 'utf8');
const TICK = 'public.fn_ca_engine_crash_watch_tick';
const STEP = 'public.fn_ca_provider_hosts_watch_step';
const KIND = 'smarter_private.ca_provider_probe_failure_kind';
const QUIET = 'public.fn_ca_engine_quiet_reason';
const ORIGIN = "'GET', 'https://ca-static.smarter.poker/build-info.json'";
const ENGINE = "'GET', 'https://engine.smarter.poker/health'";
const STEP_CALL = `${STEP}('live', jsonb_build_object(`;
const ROUTE_WHEN =
  "WHEN p_source = ''provider-hosts-watch'' AND p_alertname = ''ProviderHostsUnreachable'' AND p_severity = ''critical'' THEN ''hosting_account''";
const TITLE_WHEN = "WHEN ''hosting_account'' THEN ''Hosting Account Needs A Look''";

/** One CREATE OR REPLACE FUNCTION statement, bounded by its own terminator. */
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
/** The newest migration at or after FILE that defines `name`. */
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
/** The newest definition anywhere in the corpus (for functions FILE does not define). */
function newestAnywhere(name: string): string {
  const src = files
    .map((f) => readFileSync(join(DIR, f), 'utf8'))
    .filter((t) => t.includes(`CREATE OR REPLACE FUNCTION ${name}(`))
    .at(-1)!;
  return code(body(src, name));
}

describe('LAW: a provider suspension pages the owner', () => {
  it('is one transaction, bounded, with a live proof and no banned character', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).not.toMatch(/[\u2013\u2014]/);
    expect(sql).not.toMatch(/REFERENCES\s/);
    expect(sql).not.toMatch(/cron\.schedule/);
    const proof = /^-- @live-proof: (.*)$/m.exec(sql)![1];
    expect(proof).toMatch(
      /md5\(pg_get_functiondef\('public\.fn_ca_engine_crash_watch_tick\(\)'::regprocedure\)\) = '[0-9a-f]{32}'/
    );
    expect(proof).toContain(
      "public.fn_ca_owner_page_kind('provider-hosts-watch', 'ProviderHostsUnreachable', 'critical') = 'hosting_account'"
    );
    expect(proof).toContain("'Connection timed out after 5001 milliseconds') = 'connection'");
    expect(proof).toContain("'SSL connection timeout') = 'unattributed'");
    // It edits the tick 20261210104822 installed and refuses any other.
    expect(sql).toContain("IS DISTINCT FROM 'd2bd3db14bcfeea9e9d515b4ba2b51fb' THEN");
    expect(sql).toContain('ENGINE_WATCH_PREIMAGE_CHANGED');
  });

  it('the tick reads both hosts: the origin only when the engine gave no HTTP answer, bounded, restored', () => {
    const tick = latest(TICK);
    const engine = tick.indexOf(ENGINE);
    const gate = tick.indexOf('IF v_status IS NULL THEN', engine);
    const origin = tick.indexOf(ORIGIN);
    expect(engine).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(engine);
    expect(origin).toBeGreaterThan(gate);
    expect(tick.split(ORIGIN).length - 1).toBe(1);
    // Bounded like the DNS reading, so a failing tick stays inside 12 seconds.
    const bound = tick.slice(gate, origin);
    expect(bound).toContain("WHEN 'CURLOPT_CONNECTTIMEOUT_MS' THEN '1500' ELSE '2' END");
    expect(bound).toContain("WHEN 'CURLOPT_TIMEOUT_MS' THEN '1500' ELSE '2' END");
    expect(bound).toContain("set_config('http.timeout_msec', '0', true)");
    expect(tick).toContain("SET statement_timeout TO '12s'");
    // A failed origin read is an observation, never a failed tick; a cancel still propagates.
    const after = tick.slice(origin);
    expect(after).toMatch(
      /WHEN query_canceled OR assert_failure THEN[\s\S]*?RAISE;\s+WHEN OTHERS THEN\s+v_origin_status := NULL;\s+v_origin_error := left\(SQLERRM, 300\);/
    );
    // The shared curl options are restored after the origin read.
    expect(after).toContain('PERFORM extensions.http_reset_curlopt();');
    // The engine step runs first and unchanged; the provider step cannot undo it.
    const engineStep = tick.indexOf(
      "public.fn_ca_engine_crash_watch_step('live', jsonb_build_object("
    );
    const providerStep = tick.indexOf(STEP_CALL);
    expect(engineStep).toBeGreaterThan(origin);
    expect(providerStep).toBeGreaterThan(engineStep);
    expect(tick.slice(engineStep, providerStep)).toContain(
      "'path_rtt_sample_ms', v_rtt_ms, 'dns', v_dns));"
    );
    expect(tick.slice(providerStep)).toContain("'origin', v_origin, 'dns', v_dns));");
    expect(tick.slice(providerStep)).toMatch(/WHEN OTHERS THEN\s+RAISE WARNING/);
  });

  it('one read is answered, connection-level or unattributed, and nothing else', () => {
    const fn = code(body(sql, KIND));
    expect(fn).toContain('IMMUTABLE');
    expect(fn).toContain("WHEN p_http_status IS NOT NULL THEN 'answered'");
    // Anything that reached TLS, a name that did not resolve and a read that
    // connected and then stalled are decided before the connection patterns.
    const unattributed = fn.indexOf("strpos(p_error, 'SSL') > 0");
    const connection = fn.indexOf("p_error ILIKE '%connection timed out%'");
    expect(unattributed).toBeGreaterThan(0);
    expect(connection).toBeGreaterThan(unattributed);
    expect(fn).toContain("p_error ILIKE '%resolv%'");
    expect(fn).toContain("p_error ILIKE '%bytes received%'");
    expect(fn).toContain("p_error ILIKE '%connection refused%'");
    expect(fn).toMatch(/ELSE 'unattributed'\s+END/);
    expect(fn).not.toMatch(/p_error\s+I?LIKE\s+'%SSL_/);
  });

  it('dark needs both reads at connection level and every blind-prober protection', () => {
    const step = latest(STEP);
    expect(step).toContain(
      "IF v_engine_kind = 'answered' OR v_origin_kind = 'answered' THEN\n    v_verdict := 'answering';"
    );
    expect(step).toContain(
      "ELSIF v_engine_kind = 'connection' AND v_origin_kind = 'connection'\n" +
        "          AND v_dns = 'expected' AND NOT v_near\n" +
        '          AND NOT coalesce(v_hb >= 0 AND v_hb < 30, false) THEN\n' +
        "      v_verdict := 'dark';"
    );
    // The December 9 signature is judged for both reads, against a fresh reference.
    expect(step.split('smarter_private.ca_engine_probe_reset_near_prober(').length - 1).toBe(2);
    expect(step).toContain("s.path_rtt_sampled_at > p_now - interval '2 hours'");
    // The lease is read before the verdict.
    const lease = step.indexOf('FROM public.engine_table_leases l');
    const dark = step.indexOf("v_verdict := 'dark';");
    expect(lease).toBeGreaterThan(0);
    expect(dark).toBeGreaterThan(lease);
    // Could not tell is its own verdict with a reason, and it never emits.
    expect(step).toContain("v_verdict := 'could_not_tell';");
    expect(step).toContain("WHEN v_dns = 'changed' THEN");
    const cannot = step.indexOf("ELSIF v_verdict = 'could_not_tell' THEN");
    expect(cannot).toBeGreaterThan(dark);
    expect(step.slice(cannot)).not.toContain('fn_record_operational_alert');
    expect(step.slice(cannot)).toContain(
      'IF st.declared_at IS NULL AND st.unknown_streak >= 2 THEN'
    );
  });

  it('the cutover exclusion is the break rows, never the blanket 04:00 to 06:00 window', () => {
    const step = latest(STEP);
    expect(step).toContain(
      "public.fn_ca_engine_quiet_reason(p_now)\n         IN ('a maintenance break was in progress', 'inside a logged maintenance break') THEN"
    );
    expect(step).toContain("v_verdict := 'maintenance_break';");
    expect(step).not.toContain('4 to 6 AM');
    // The strings the step compares are the ones the quiet rule returns. Only
    // these two return values are read here: the rest of that function belongs
    // to its own lane and is free to change (its 04:00 to 06:00 branch included).
    const quiet = newestAnywhere(QUIET);
    expect(quiet).toContain("THEN 'a maintenance break was in progress'");
    expect(quiet).toContain("THEN 'inside a logged maintenance break'");
  });

  it('the threshold is 180 seconds and 8 dark samples, with its basis written beside it', () => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${STEP}(`);
    const raw = sql.slice(start, sql.indexOf('$function$;', start));
    expect(raw).toContain("c_min_dark constant interval := interval '180 seconds';");
    expect(raw).toContain('c_min_dark_samples constant integer := 8;');
    expect(raw).toContain("c_reannounce constant interval := interval '12 hours 1 minute';");
    // Derived, not guessed (CLAUDE.md 10.84): the basis is stated.
    expect(raw).toContain('41-second');
    expect(sql).toContain('THE THRESHOLD AND ITS BASIS');
    expect(sql).toContain('lasted 41 seconds');
    expect(sql).toContain('about 2 of the 5');
    const step = latest(STEP);
    expect(step).toContain(
      'IF st.declared_at IS NULL AND p_now - st.dark_since >= c_min_dark\n' +
        '       AND st.dark_samples >= c_min_dark_samples THEN'
    );
    expect(step).toContain(
      'ELSIF st.declared_at IS NOT NULL AND p_now - st.last_emit_at >= c_reannounce THEN'
    );
  });

  it('the alert is its own name, says what to check, and resolves when a host answers', () => {
    const step = latest(STEP);
    expect(step).toContain(
      "CASE WHEN p_key = 'drill' THEN 'ProviderHostsWatchDrill' ELSE 'ProviderHostsUnreachable' END"
    );
    expect(step).not.toContain('EngineUnreachable');
    expect(step).toContain(
      "public.fn_record_operational_alert('provider-hosts-watch', v_event_key, v_alertname, 'firing', 'critical',"
    );
    expect(step).toContain('Every server at the hosting provider stopped answering at once');
    expect(step).toContain("Check the provider''s invoices and status page first.");
    expect(step).toContain('Recovery is automatic after payment.');
    // Times the owner reads are Central.
    expect(step).toContain("AT TIME ZONE 'America/Chicago'");
    expect(step).toContain("'annotations', jsonb_build_object('summary', v_summary)");
    expect(step).toContain("st.alert_event_key || ':resolved'");
    expect(step).toContain("'resolves', st.alert_event_key");
    expect(step).not.toMatch(/\u2014/);
  });

  it('the owner page route gains hosting_account, fed by that alert alone', () => {
    expect(sql).toContain(ROUTE_WHEN);
    expect(sql).toContain(TITLE_WHEN);
    expect(sql).toContain(
      "INSERT INTO public.ca_owner_page_state (kind) VALUES ('hosting_account')"
    );
    expect(sql).toMatch(
      /'hand_delay', 'domain_renewal', 'certificate_expiry',\s+'hosting_account'\)\) NOT VALID;/
    );
    expect(sql).toContain('VALIDATE CONSTRAINT ca_owner_page_state_kind_check');
    // Patched by exact anchor on the route 20261217184459 left, never rewritten.
    expect(sql).toContain("c_kind_old constant text := E'THEN ''certificate_expiry''\\n  END;';");
    expect(sql).toContain('anchor did not match exactly once');
    // No Messenger message and no second road to the owner (owner decision 2026-12-10).
    const patch = sql.slice(sql.indexOf('DO $patch$'), sql.indexOf('$patch$;'));
    expect(patch).not.toMatch(/messenger|fn_send_message|social_messages/i);
    expect(code(body(sql, STEP))).not.toContain('fn_raise_notification');
  });

  it('proves one host down and a blind prober page nobody, both dark pages once, then unwinds', () => {
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_provider_hosts_watch_step$/m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_owner_page_kind$/m);
    expect(sql).toContain("'one host down with the other answering was read as the provider: %'");
    expect(sql).toContain("'a blind prober was read as the provider: %'");
    expect(sql).toContain("'the provider was declared dark before 180 seconds: %'");
    expect(sql).toContain("'both hosts dark for 180 seconds did not declare: %'");
    expect(sql).toContain("'one dark episode recorded % firing alerts: %'");
    expect(sql).toContain("'probe-20261218164513'");
    expect(sql).toContain(
      "'two firing rows of one provider episode paged the owner % times, expected once'"
    );
    expect(sql.split("RAISE EXCEPTION 'probe-unwind';").length - 1).toBe(2);
  });

  it('the state and the record are private, and the record is append-only', () => {
    for (const t of ['ca_provider_hosts_watch_state', 'ca_provider_hosts_events']) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS smarter_private.${t} (`);
      expect(sql).toContain(`ALTER TABLE smarter_private.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(
        `REVOKE ALL ON smarter_private.${t} FROM PUBLIC, anon, authenticated, service_role;`
      );
    }
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON smarter_private.ca_provider_hosts_events');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_provider_hosts_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;'
    );
  });

  it('the alert is classified monitoring_self by a data-only follow-on', () => {
    expect(files.indexOf(CLASS_FILE)).toBeGreaterThan(files.indexOf(FILE));
    const cls = readFileSync(join(DIR, CLASS_FILE), 'utf8');
    expect(cls).toContain("SELECT 100, '%', 'ProviderHostsUnreachable', '%', 'monitoring_self',");
    expect(cls).toContain("'critical', false, true, ''");
    expect(code(cls)).not.toMatch(/^\s*(create|alter|drop|grant|revoke|truncate)\b/im);
    expect(cls).toMatch(/^-- @live-proof: /m);
    expect(cls).not.toMatch(/[\u2013\u2014]/);
  });

  it('has a native proof with a workflow, a declared resolve path and a runbook section', () => {
    const proof = 'scripts/ci/test-a-provider-suspension-pages-the-owner.py';
    expect(existsSync(join(ROOT, proof))).toBe(true);
    const wf = readFileSync(
      join(ROOT, '.github', 'workflows', 'a-provider-suspension-pages-the-owner.yml'),
      'utf8'
    );
    expect(wf).toContain(`python3 ${proof}`);
    expect(wf).toContain(`supabase/migrations/${FILE}`);
    expect(wf).not.toMatch(/^\s*schedule:/m);
    const registry = JSON.parse(
      readFileSync(
        join(ROOT, 'docs', 'reliability-controller', 'alert-producer-resolution.json'),
        'utf8'
      )
    ).sources;
    expect(registry['provider-hosts-watch'].kind).toBe('twin-event');
    expect(registry['provider-hosts-watch'].resolvers).toEqual(['fn_ca_provider_hosts_watch_step']);
    const runbook = readFileSync(join(ROOT, 'docs', 'runbooks', 'engine-down.md'), 'utf8');
    const section = runbook.slice(
      runbook.indexOf('## Every Host Dark At Once'),
      runbook.indexOf('## What not to do')
    );
    expect(runbook.indexOf('## Every Host Dark At Once')).toBeGreaterThan(0);
    expect(section).toContain('ROUTER_EXTERNAL_TARGET_CONNECTION_ERROR');
    expect(section).toContain('ProviderHostsUnreachable');
    expect(section).toContain('Do not SSH');
    expect(section).toContain('about 11');
    expect(section).toContain('https://ca-static.smarter.poker/build-info.json');
    expect(section).toContain('needs no repair job');
    expect(runbook).not.toMatch(/\u2014/);
  });

  it('no later migration drops the second read, the verdict, the route or the record', () => {
    const index = files.indexOf(FILE);
    for (const f of files.slice(index + 1)) {
      const later = code(readFileSync(join(DIR, f), 'utf8'));
      expect(later, f).not.toMatch(
        /DROP\s+(TABLE|FUNCTION|TRIGGER)\s+(IF\s+EXISTS\s+)?[^;]*ca_provider_(hosts_watch_state|hosts_events|probe_failure_kind)/i
      );
      expect(later, f).not.toMatch(
        /DROP\s+FUNCTION\s+(IF\s+EXISTS\s+)?[^;]*fn_ca_provider_hosts_watch_step/i
      );
      expect(later, f).not.toMatch(/DISABLE\s+TRIGGER\s+[^;]*ca_provider_hosts_events/i);
      expect(later, f).not.toMatch(
        /DELETE\s+FROM\s+(public\.)?ca_owner_page_state[^;]*hosting_account/i
      );
      if (later.includes(`CREATE OR REPLACE FUNCTION ${TICK}(`)) {
        expect(later, `${f} redefines the tick without the second provider host`).toContain(ORIGIN);
        expect(later, `${f} redefines the tick without the provider verdict`).toContain(STEP_CALL);
      }
      if (later.includes(`CREATE OR REPLACE FUNCTION ${STEP}(`)) {
        expect(later, `${f} redefines the provider step without the dark rule`).toContain(
          "v_engine_kind = 'connection' AND v_origin_kind = 'connection'"
        );
        expect(later, f).toContain("c_min_dark constant interval := interval '180 seconds';");
        expect(later, f).toContain("v_verdict := 'could_not_tell';");
      }
      // The route is patched by anchor; a file that redefines it whole must keep the kind.
      if (later.includes('CREATE OR REPLACE FUNCTION public.fn_ca_owner_page_kind(')) {
        expect(later, `${f} redefines the owner page route without hosting_account`).toContain(
          "'hosting_account'"
        );
      }
      if (/ca_owner_page_state_kind_check\s+CHECK/i.test(later)) {
        expect(later, `${f} rewrites the kind list without hosting_account`).toContain(
          "'hosting_account'"
        );
      }
    }
  });
});
