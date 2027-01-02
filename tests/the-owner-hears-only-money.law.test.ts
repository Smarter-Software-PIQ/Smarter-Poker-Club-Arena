/**
 * THE OWNER HEARS ONLY MONEY (owner decision, Dan, 2026-12-10 01:25 Chicago:
 * "NARROW").
 *
 * On 2026-12-09 the SmarterPokerOfficial account sent the owner 17+ Messenger
 * messages and pushes: engine health unreachable/recovered, engine drills,
 * AI AGENT NEEDED escalations for monitoring alarms, reminders. Migration
 * 20261210073140 hard-codes the policy in the functions:
 *
 *   - only a critical, non-drill money_integrity incident is ever queued for
 *     the owner; every other notification is born suppressed and never sent;
 *   - queued money escalations reach him only in ONE summary per
 *     America/Chicago day (from 08:00), keyed by the date, with one push;
 *   - reliability_settings.notify_mode and max_dm_per_hour are not read, so a
 *     settings flip cannot reopen the noise;
 *   - engine cutover cycle notes are recorded, never messaged;
 *   - the drill passes when it is recorded and withheld.
 *
 * WIDENED 2026-12-25 (Dan: "IF ITS A CRITICAL ISSUE, IT SHOULD BE SENT TO MY
 * MESSENGER INSIDE OF SMARTER POKER", migration 20270101193000): the policy
 * now hears a critical non-drill incident of any class while it is still a
 * problem, through the same one summary a day. Pinned by
 * tests/a-critical-issue-reaches-the-owners-messenger.law.test.ts.
 *
 * This law reads the NEWEST definition of every door in supabase/migrations,
 * so a later migration that reopens one fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261210073140_the_owner_hears_only_money.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const rootSql = readFileSync(join(DIR, ROOT), 'utf8');
const AM = readFileSync(join(__dirname, '..', 'infra', 'monitoring', 'alertmanager.yml'), 'utf8');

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

describe('the owner hears only money', () => {
  it('the root migration is one transaction, pinned to the bodies it replaces, with a live proof', () => {
    expect(rootSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(rootSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(rootSql).toMatch(/^-- @live-proof: /m);
    expect(rootSql).not.toMatch(/[–—]/);
    for (const md5 of [
      '58a490e139d8a1d5a488ef1e53cdcddd',
      '90d4d70d4baaccd5e4969e3e474745b5',
      '203ae4157ec31ed103da6859b9dd4442',
      'f84f196858deab63b07560140d55769d',
      '86f9e23dec877b2e384cfbcf971ce239',
    ]) {
      expect(rootSql).toContain(`'${md5}'`);
    }
    for (const target of [
      'smarter_private.reliability_deliver_notifications',
      'smarter_private.reliability_owner_money_summary',
      'public.fn_ca_note_cycle_did_not_seal',
      'public.fn_reliability_drill',
    ]) {
      expect(rootSql).toContain(`-- @probe-for: ${target}`);
    }
  });

  it('the rejected all-off draft never ships', () => {
    expect(files.some((f) => f.includes('owner_receives_no_reliability_messages'))).toBe(false);
  });

  it('the policy hears money, only critical, never a drill (widened to every critical issue 2026-12-25)', () => {
    const { file, body } = latest('smarter_private.reliability_owner_hears');
    expect(body, file).not.toContain('incident_class');
    expect(body, file).toContain("i.severity = 'critical'");
    expect(body, file).toContain("i.source IS DISTINCT FROM 'reliability-drill'");
    expect(body, file).toMatch(/!~\* 'drill'/);
    expect(body, file).not.toMatch(/notify_mode|reliability_settings/);
  });

  it('only a money escalation is queued; everything else is born suppressed, whatever notify_mode says', () => {
    const { file, body } = latest('smarter_private.reliability_enqueue_notification');
    expect(body, file).toContain("v_state text := 'suppressed_observe';");
    expect(body, file).toMatch(
      /IF p_kind = 'escalation' AND smarter_private\.reliability_owner_hears\(p_incident_id\) THEN\s+v_state := 'queued';/
    );
    expect(body.match(/v_state := 'queued'/g), file).toHaveLength(1);
    expect(body, file).not.toMatch(/notify_mode|reliability_settings/);
    // The rendered handoff still lands on the row for agents.
    expect(body, file).toContain('reliability_render_escalation(p_incident_id, p_kind, v_id)');
  });

  it('escalation grouping never hides a money incident in a message already sent or suppressed', () => {
    const { file, body } = latest('smarter_private.reliability_escalate');
    expect(body, file).toContain(
      'v_hears := smarter_private.reliability_owner_hears(p_incident_id);'
    );
    expect(body, file).toContain("x.kind = 'escalation' AND x.state = 'queued'");
    expect(body, file).not.toMatch(/notify_mode/);
  });

  it('the outbox never sends a message or a push itself, and reads no notify setting', () => {
    const { file, body } = latest('smarter_private.reliability_deliver_notifications');
    expect(body, file).not.toMatch(/fn_send_message|social_messages|push_outbox/);
    expect(body, file).not.toMatch(/notify_mode|max_dm_per_hour/);
    expect(body, file).toContain('smarter_private.reliability_owner_hears(n.incident_id)');
    expect(body, file).toMatch(
      /IF p_only_id IS NULL THEN\s+v_summary := smarter_private\.reliability_owner_money_summary\(NULL\);/
    );
    expect(body, file).toContain(
      "RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only'"
    );
  });

  it('money reaches the owner in at most one summary per Chicago day, from 08:00, with one push', () => {
    const { file, body } = latest('smarter_private.reliability_owner_money_summary');
    expect(body, file).toContain("AT TIME ZONE 'America/Chicago'");
    expect(body, file).toContain("c_send_from CONSTANT time := time '08:00';");
    expect(body, file).toContain('ON CONFLICT (summary_date) DO NOTHING;');
    expect(body, file).toContain("md5('reliability-money-summary:' || v_day::text)::uuid");
    // A morning with nothing to tell is that day's too: the first issue after it waits.
    expect(body, file).toContain("'Nothing was still wrong. No message was sent.'");
    expect(body, file).toContain('smarter_private.reliability_owner_hears(i.id)');
    expect(body.match(/public\.fn_send_message_once\(/g), file).toHaveLength(1);
    expect(body.match(/INSERT INTO public\.push_outbox/g), file).toHaveLength(1);
    expect(body, file).not.toMatch(/notify_mode|max_dm_per_hour|LOOP/);
    expect(rootSql).toContain('summary_date     date PRIMARY KEY');
  });

  it('every line of the summary says what happened and where, and claims no work nobody is doing', () => {
    // Dan, 2026-12-25: "TELL ME WHAT THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED".
    const { file, body } = latest('smarter_private.reliability_owner_money_summary');
    expect(body, file).toContain('smarter_private.owner_issue_line(k.id, p_now)');
    expect(latest('smarter_private.owner_issue_line').body).toContain(
      'smarter_private.ca_owner_money_incident_line(p_incident_id)'
    );
    expect(body, file).not.toMatch(/Agents hold every handoff|i\.alertname/);
    const line = latest('smarter_private.ca_owner_money_incident_line').body;
    expect(line).toContain('no agent has claimed it');
    expect(line).toContain('smarter_private.reliability_incident_claims');
    expect(line).toMatch(
      /public\.tables[\s\S]*public\.tournaments[\s\S]*public\.clubs[\s\S]*public\.profiles/
    );
  });

  it('the engine cutover cycle note is recorded and never messaged', () => {
    const { file, body } = latest('public.fn_ca_note_cycle_did_not_seal');
    expect(body, file).toContain('INSERT INTO smarter_private.ca_cutover_cycle_notes');
    expect(body, file).not.toMatch(
      /social_messages|fn_send_message|push_outbox|reliability_owner_conversation/
    );
  });

  it('the drill passes when recorded and withheld, and writes no message or push', () => {
    const { file, body } = latest('public.fn_reliability_drill');
    expect(body, file).toContain("'expected_outcome', 'recorded_and_withheld'");
    expect(body, file).toContain("n.state = 'suppressed_observe'");
    expect(body, file).toContain('v_messages = 0 AND v_pushes = 0');
    expect(body, file).not.toMatch(/INSERT INTO public\.(social_messages|push_outbox)/);
  });

  it('no later migration sends to the owner conversation or pushes a reliability escalation outside the summary', () => {
    const rootIndex = files.indexOf(ROOT);
    expect(rootIndex).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(rootIndex + 1)) {
      const later = readFileSync(join(DIR, f), 'utf8');
      expect(later, `${f} drops the owner policy`).not.toMatch(
        /DROP\s+FUNCTION[^;]*reliability_owner_(hears|money_summary)/i
      );
      expect(later, `${f} drops the one-summary-a-day key`).not.toMatch(
        /DROP\s+TABLE[^;]*reliability_owner_money_summaries/i
      );
    }
  });

  it('Alertmanager emails the owner only through the delivery-loss safety net, never about the engine', () => {
    // Owner decision 2026-12-10: no engine, drill, cutover or non-critical
    // alert reaches the owner by any channel. The only owner address in the
    // monitoring config belongs to email-delivery-loss (the inbox road itself
    // is down, at most once a day).
    const receivers = AM.slice(AM.indexOf('\nreceivers:'));
    const blocks = receivers.split(/\n {2}- name: /).slice(1);
    // The owner's address is read from the delivery-loss receiver itself, so
    // no personal address is written in a source file.
    const lossBlock = blocks.find((b) => b.startsWith('email-delivery-loss')) ?? '';
    const ownerEmail = /- to: '([^']+)'/.exec(lossBlock)?.[1] ?? '';
    expect(ownerEmail, 'email-delivery-loss names its recipient').toMatch(/@/);
    expect(ownerEmail).not.toBe('admin@smarter.poker');
    const owners = blocks.filter((b) => b.includes(ownerEmail)).map((b) => b.split('\n')[0].trim());
    expect(owners).toEqual(['email-delivery-loss']);
    expect(AM).not.toContain('receiver: email-engine-crash');
    const deliveryLoss = [
      ...AM.matchAll(
        /- alertname=~"([^"]+)"\n\s+- severity="critical"\n\s+receiver: email-delivery-loss/g
      ),
    ]
      .map((m) => m[1])
      .join('|');
    expect(AM.match(/receiver: email-delivery-loss/g)).toHaveLength(2);
    expect(deliveryLoss).toBe(
      'PagerDeliveryFailing|WorldHubUnreachableFromMonitoring|DomainRegistrationExpiresWithin21Days|DomainRegistrationExpiresWithin7Days|TlsCertificateExpiresWithin7Days'
    );
    expect(deliveryLoss).not.toMatch(/Engine|Drill|Cutover/);
  });
});
