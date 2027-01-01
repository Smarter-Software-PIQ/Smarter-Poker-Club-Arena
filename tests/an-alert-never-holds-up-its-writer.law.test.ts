import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * An alert never holds up the write that raised it.
 *
 * Money and game writes raise alerts inside their own transactions. On
 * 2026-12-31 two of them that raised two kinds of alert in opposite order
 * deadlocked on the owner page route's state row, and one write failed. The
 * alert row now only queues its page, and every lock an alert still needs is
 * given up after 50 ms and taken after the commit instead.
 *
 * tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts shows it on PostgreSQL.
 * Registry: docs/laws.d/tests-an-alert-never-holds-up-its-writer.md
 */
const root = resolve(__dirname, '..');
const dir = resolve(root, 'supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const at = files.findIndex((f) =>
  f.endsWith('_an_alert_never_holds_up_the_write_that_raised_it.sql')
);
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8').replace(/^\s*--.*$/gm, '');
const sql = read(files[at]);
const later = files.slice(at + 1).map((f) => [f, read(f)] as const);

describe('an alert never holds up the write that raised it', () => {
  it('the alert row only queues its page', () => {
    expect(sql).toMatch(
      /CREATE TRIGGER zz_a_real_alert_reaches_the_owner AFTER INSERT ON public\.operational_alert_events\s+FOR EACH ROW WHEN \(NEW\.status = 'firing'\) EXECUTE FUNCTION smarter_private\.ca_owner_page_enqueue\(\);/
    );
    const body = sql.slice(
      sql.indexOf('FUNCTION smarter_private.ca_owner_page_enqueue()'),
      sql.indexOf('REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_enqueue()')
    );
    expect(body.match(/\b(?:INSERT INTO|UPDATE|DELETE FROM) [\w.]+/g)).toEqual([
      'INSERT INTO smarter_private.ca_owner_page_outbox',
    ]);
    expect(body).not.toMatch(/FOR (?:UPDATE|SHARE|NO KEY)|advisory/i);
    for (const [name, text] of later)
      expect(text, `${name} runs the owner page route inside the writer's transaction`).not.toMatch(
        /CREATE (?:CONSTRAINT )?TRIGGER[^;]*\bON public\.operational_alert_events\b[^;]*fn_ca_a_real_alert_reaches_the_owner/
      );
  });

  it('a lock an alert still needs is given up long before a deadlock can form', () => {
    expect(sql).toContain("SET lock_timeout TO '50ms'\nAS $function$");
    expect(sql).toContain(
      "ALTER FUNCTION smarter_private.reliability_trg_operational_alert_intake() SET lock_timeout TO '50ms';"
    );
    for (const [name, text] of later)
      for (const fn of [
        'public.fn_ca_raise_drift_incident',
        'public.fn_ca_financial_alert_to_incident',
        'smarter_private.reliability_trg_operational_alert_intake',
      ]) {
        const from = text.lastIndexOf(`FUNCTION ${fn}(`);
        if (from < 0 || !/CREATE (?:OR REPLACE )?$/.test(text.slice(0, from))) continue;
        expect(
          text.slice(from, text.indexOf('AS $', from)),
          `${name} redefines ${fn} without its 50 ms limit`
        ).toMatch(/SET lock_timeout TO '50ms'/);
      }
  });

  it('a page or a mirror alert that meets a lock is queued with its finding, never swallowed', () => {
    const rethrow =
      "IF SQLSTATE IN ('55P03', '40P01') AND current_setting('ca.finding_can_be_queued', true) = 'on' THEN RAISE; END IF;";
    expect(sql.split(rethrow)).toHaveLength(3);
    expect(sql).toMatch(
      /set_config\('ca\.finding_can_be_queued', 'on', true\);\s+PERFORM public\.fn_ca_incident_notify\(/
    );
    for (const [name, text] of later) {
      const from = text.lastIndexOf('FUNCTION public.fn_ca_incident_notify(');
      if (from < 0 || !/CREATE (?:OR REPLACE )?$/.test(text.slice(0, from))) continue;
      const body = text.slice(from, text.indexOf('$function$;', from));
      expect(body.split(rethrow).length - 1, `${name} swallows the lock error of a page`).toBe(
        body.match(/EXCEPTION WHEN OTHERS THEN/g)?.length
      );
    }
    // The proof runs what production runs: no stand-in for what takes a lock.
    const stubs = readFileSync(
      resolve(root, 'tests/fixtures/alert-route-drill/writer-stubs.sql'),
      'utf8'
    );
    expect(stubs).not.toMatch(
      /FUNCTION public\.fn_(?:ca_incident_notify|raise_server_financial_alert|raise_notification|record_operational_alert)\(/
    );
  });

  it('an alert from outside needs no job to reach him', () => {
    expect(sql).toMatch(
      /CREATE CONSTRAINT TRIGGER an_alert_from_outside_needs_no_job AFTER INSERT ON smarter_private\.ca_owner_page_outbox\s+DEFERRABLE INITIALLY DEFERRED FOR EACH ROW\s+WHEN \(NEW\.done_at IS NULL AND NEW\.source IN \('alertmanager', 'hetzner-network-watch'\)\)/
    );
    for (const [name, text] of later) {
      if (text.includes('an_alert_from_outside_needs_no_job'))
        expect(text, `${name} makes EngineDown wait for a job`).toMatch(
          /CREATE CONSTRAINT TRIGGER an_alert_from_outside_needs_no_job/
        );
      // That page is sent in its writer's transaction, so the writer may be
      // nothing but the intake. The drill unwinds what it writes.
      if (!/FUNCTION public\.fn_ca_alert_route_drill\(/.test(text))
        expect(text, `${name} writes an Alertmanager alert in the database`).not.toMatch(
          /fn_record_operational_alert\(\s*'alertmanager'/
        );
    }
  });

  it('the sender commits after each page', () => {
    const drain = sql.slice(
      sql.indexOf('PROCEDURE smarter_private.ca_owner_pages_drain('),
      sql.indexOf('REVOKE ALL ON PROCEDURE')
    );
    expect(drain).toMatch(/ca_owner_page_send\(v_id\);\s+COMMIT;/);
    expect(drain).toMatch(/ca_incident_raise_file\(v_id\);\s+COMMIT;/);
    expect(drain).not.toContain('SECURITY DEFINER');
    expect(sql).toContain('CALL smarter_private.ca_owner_pages_drain();');
    // The job that sends them: whoever schedules it last keeps both halves.
    for (const [name, text] of [[files[at], sql] as const, ...later])
      if (text.includes("cron.schedule('ca-bulk-read-gives-way-10s'"))
        expect(text, `${name} stops sending the owner's pages`).toContain(
          "'CALL smarter_private.ca_ten_second_round()'"
        );
  });

  it('nobody writes an all-clear to the owner', () => {
    // Dan, 2026-12-31: no message that a problem is over.
    for (const [name, text] of [[files[at], sql] as const, ...later])
      expect(text, `${name} prepares an all-clear`).not.toMatch(
        /SET[^;]*\ball_clear_at\s*=|owner-all-clear|'ALL CLEAR/i
      );
  });
});
