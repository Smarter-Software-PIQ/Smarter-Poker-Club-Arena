/**
 * A CRITICAL ISSUE REACHES THE OWNER'S MESSENGER (owner order, Dan,
 * 2026-12-25 10:41 Chicago): "IF THERE IS AN ISSUE OR SOMETHING THAT NEEDS TO
 * BE FIXED OR MY ATTENTION, IT SHOULD BE THERE [the daily email], IF ITS A
 * CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER".
 *
 * Until migration 20270101193000 the Reliability Controller's owner policy
 * (smarter_private.reliability_owner_hears) still let through money_integrity
 * alone, so 8 to 25 critical non-money incidents a day (tournaments, tables,
 * releases, database, security, monitoring) were recorded and never sent.
 *
 * The policy now: a critical, non-drill incident of ANY class reaches him;
 * while it is still a problem. Recovered, closed and verifying are over, and a money
 * finding its second reading did not confirm stays with the agents.
 * Volume stays the 2026-12-10 "NARROW" shape: one Messenger summary per
 * America/Chicago day from 08:00 with one push (pinned with the rest of the
 * delivery rules by tests/the-owner-hears-only-money.law.test.ts).
 *
 * This law reads the NEWEST definition of each door in supabase/migrations,
 * so a later migration that narrows the policy back to money fails here. The
 * native replay of the policy is scripts/ci/test-reliability-runbooks.py.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import { newestPageKind } from './helpers/ownerAlertRoute';
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const MIG = '20270101193000_a_critical_issue_that_is_still_open_reaches_his_messenger.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const migSql = readFileSync(join(DIR, MIG), 'utf8');

function latest(fn: string): { file: string; body: string } {
  const head = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${fn.replace(/\./g, '\\.')}\\s*\\(`,
    'i'
  );
  for (let i = files.length - 1; i >= 0; i -= 1) {
    const file = files[i]!;
    const sql = readFileSync(join(DIR, file), 'utf8');
    const m = head.exec(sql);
    if (!m) continue;
    const rest = sql.slice(m.index);
    const end = rest.search(/\$(function|fn)\$;/);
    return { file, body: end > 0 ? rest.slice(0, end) : rest };
  }
  throw new Error(`no definition of ${fn}`);
}

describe("a critical issue reaches the owner's Messenger", () => {
  it('the migration is one non-engine transaction pinned to the bodies it replaces, with a live proof', () => {
    expect(migSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(migSql.match(/^-- @live-proof: /gm)).toHaveLength(2);
    expect(migSql).not.toMatch(/[–—]/);
    expect(engineObjectsChanged(migSql)).toEqual([]);
    expect(isNonEngineMigration(migSql)).toBe(true);
    expect(
      replacesMd5Pins(migSql)
        .map((p) => p.signature)
        .sort()
    ).toEqual([
      'smarter_private.reliability_owner_hears(uuid)',
      'smarter_private.reliability_owner_money_summary(timestamp with time zone)',
    ]);
    // It touches no existing notification row, so nothing old is sent at go-live.
    const outsideBodies = migSql.replace(/\$function\$[\s\S]*?\$function\$/g, '');
    expect(outsideBodies).not.toMatch(
      /(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+smarter_private\.reliability_notifications/i
    );
  });

  it('the owner hears a critical, non-drill incident of any class, not money alone', () => {
    const { file, body } = latest('smarter_private.reliability_owner_hears');
    expect(file >= MIG, file).toBe(true);
    expect(body, file).toContain("i.severity = 'critical'");
    expect(body, file).toContain("i.source IS DISTINCT FROM 'reliability-drill'");
    expect(body, file).toMatch(/!~\* 'drill'/);
    // What is over is not listed, and verifying is over: its source has sent its all-clear.
    expect(body, file).toContain(
      "coalesce(i.status, '') NOT IN ('recovered', 'closed', 'verifying')"
    );
    expect(body, file).toContain('AND NOT smarter_private.ca_money_finding_is_held(i.id)');
    // No class may narrow it again.
    expect(body, file).not.toMatch(/incident_class/);
    expect(body, file).not.toMatch(/notify_mode|reliability_settings/);
  });

  it('every escalation the policy hears is queued, and nothing else is', () => {
    const { file, body } = latest('smarter_private.reliability_enqueue_notification');
    expect(body, file).toMatch(
      /IF p_kind = 'escalation' AND smarter_private\.reliability_owner_hears\(p_incident_id\) THEN\s+v_state := 'queued';/
    );
    expect(body, file).not.toMatch(/incident_class\s*=\s*'money_integrity'/);
  });

  it('the one daily summary is about critical issues, not money only, and still sends once with one push', () => {
    const { file, body } = latest('smarter_private.reliability_owner_money_summary');
    expect(body, file).toContain("'CRITICAL ISSUES DAILY SUMMARY, '");
    expect(body, file).toContain("'Critical Issues Daily Summary',");
    expect(body, file).not.toMatch(/MONEY INTEGRITY DAILY SUMMARY|critical money-integrity/);
    expect(body, file).toContain('smarter_private.reliability_owner_hears(i.id)');
    expect(body, file).toContain("c_send_from CONSTANT time := time '08:00';");
    expect(body.match(/public\.fn_send_message_once\(/g), file).toHaveLength(1);
    expect(body.match(/INSERT INTO public\.push_outbox/g), file).toHaveLength(1);
  });

  const plain = () => latest('smarter_private.owner_plain_issue').body;
  const summary = () => latest('smarter_private.reliability_owner_money_summary').body;

  it('a daily check that failed once without finding anything stays with the agents until it fails again', () => {
    expect(latest('smarter_private.reliability_owner_hears').body).toContain(
      "AND coalesce((smarter_private.owner_plain_issue(i.id) ->> 'tell')::boolean, true)"
    );
    expect(plain()).toContain(
      "WHEN w.once_a_day THEN v_found OR v_msg ~ ' ([2-9]|[0-9]{2,})x in a row' OR i.last_firing_at >= i.opened_at + interval '20 hours'"
    );
    // Nothing is silenced for good, and an alert this cannot read is told.
    expect(plain()).toContain(
      "WHEN NOT w.theirs THEN i.last_firing_at >= i.opened_at + interval '7 days'"
    );
    expect(plain()).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]*RETURN NULL;/);
    // A closed room is known by its own row, never by its name or number.
    expect(plain()).toContain(
      'COALESCE(NOT v.is_active AND NOT v.commander_enabled, false) AS closed'
    );
    expect(plain()).not.toMatch(/1996|JAQK/);
    expect(summary()).toMatch(/i\.opened_at >= c_untold_from[\s\S]*m\.created_at >= i\.opened_at/);
  });

  it('one problem is one line, however many alerts it raised', () => {
    expect(summary()).toContain('WHEN p.key IS NOT NULL THEN p.key');
    expect(summary()).toContain('PARTITION BY x0.problem_key');
    expect(plain()).toContain("v_key := 'facebook-sign-in'");
    expect(plain()).toContain("v_key := 'monday-close:'");
    // Only the alerts that say the close has not finished. Money missing from it is its own line.
    expect(plain()).not.toMatch(/weekly-close:(payouts|square_ups)|MondayCloseCheckMismatch/);
  });

  it('a line says what stopped working, never a job address or the text of an error', () => {
    expect(summary()).toContain('smarter_private.owner_issue_line(k.id, p_now)');
    const words = [
      ...plain().matchAll(
        /^ {6}\('(\/api\/[^']+)', '((?:[^']|'')+)', (?:true|false), (?:true|false)\)/gm
      ),
    ];
    expect(words.length).toBeGreaterThanOrEqual(30);
    for (const [, path, what] of words)
      expect(what, path).not.toMatch(
        /\/|_|\b(job|cron|probe|canary|HTTP|API|runbook|Open ?Claw)\b/i
      );
  });

  it('after 8 AM nothing but the kinds that go at once is sent the same day', () => {
    expect(summary()).toMatch(
      /IF v_incidents IS NULL THEN[\s\S]*INSERT INTO smarter_private\.reliability_owner_money_summaries[\s\S]*'nothing still critical'/
    );
    expect(summary()).not.toContain("'nothing new'");
    // What goes at once is named in one place and includes money, stopped games and the engine.
    const kinds = newestPageKind();
    for (const kind of [
      'money',
      'dealing',
      'engine_unreachable',
      'tournament_frozen',
      'settlement_blocked',
    ])
      expect(kinds).toContain(`'${kind}'`);
  });

  it('the native replay proves the policy on PostgreSQL', () => {
    const proof = readFileSync(join(ROOT, 'scripts', 'ci', 'test-reliability-runbooks.py'), 'utf8');
    expect(proof).toContain(MIG);
    expect(proof).toContain("reliability_owner_hears('{cleared_gap}')\") == 'f'");
    expect(proof).toContain("reliability_owner_hears('{warning}')\") == 'f'");
    expect(proof).toContain("reliability_owner_hears('{drill}')\") == 'f'");
  });
});
