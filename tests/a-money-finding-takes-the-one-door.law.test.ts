import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SINK,
  OWNER,
  functionsIn,
  migrationFiles,
  migrationText,
  ownerMessageWriters,
} from './helpers/ownerMessageWriters';
import { newestFunctionText } from './helpers/newestFunctionText';

/**
 * A money finding takes the one door to an owner's bell, phone and Messenger.
 *
 * On 2026-12-31 the promo audit wrote to him itself, three times, about a leak
 * that was not one. Registry: docs/laws.d/tests-a-money-finding-takes-the-one-door.md
 */
const registry = JSON.parse(
  readFileSync(resolve(__dirname, '../docs/attestation/owner-message-writers.json'), 'utf8')
) as {
  money_past_the_door_at_most: number;
  writers: Record<string, { kind: string; why: string }>;
};
const FILE = '_a_promo_leak_takes_the_one_door_to_the_owner.sql';
const undeclared = (names: Iterable<string>) =>
  [...names].filter((name) => !(name in registry.writers));

describe('a money finding takes the one door to an owner', () => {
  it('every function that can write to an owner is declared with its reason', () => {
    const found = ownerMessageWriters();
    // The edit below is not a whole definition; the audit itself is read on its own.
    found.delete('public.fn_ca_promo_run_scheduled_leak_audit');
    expect(found.size).toBeGreaterThan(50);
    expect(
      undeclared(found.keys()),
      'New: it can message an owner. If it says money is wrong or missing, file it with fn_ca_raise_drift_incident and send nothing. Otherwise declare it in docs/attestation/owner-message-writers.json.'
    ).toEqual([]);
    for (const [name, { kind, why }] of Object.entries(registry.writers)) {
      expect(
        ['door', 'carries', 'money_past_the_door', 'report', 'game', 'business', 'support'],
        name
      ).toContain(kind);
      expect(why.length, name).toBeGreaterThan(20);
    }
  }, 60_000);

  it('the list of those that go past the door only shrinks', () => {
    const past = Object.values(registry.writers).filter((w) => w.kind === 'money_past_the_door');
    expect(past.length).toBeLessThanOrEqual(registry.money_past_the_door_at_most);
    expect(registry.money_past_the_door_at_most).toBeLessThanOrEqual(11);
  });

  it('no later migration puts such a message into a function by editing its text', () => {
    const after = migrationFiles();
    const from = after.findIndex((f) => f.endsWith(FILE));
    expect(from).toBeGreaterThan(0);
    for (const file of after.slice(from + 1)) {
      const { rest } = functionsIn(file, migrationText(file));
      expect(
        SINK.test(rest) && OWNER.test(rest),
        `${file} edits a message to an owner into a function: write that function whole, so this law can read it`
      ).toBe(false);
    }
  });

  it('the reader sees a new one', () => {
    const made = (body: string) =>
      functionsIn(
        'x.sql',
        `CREATE OR REPLACE FUNCTION public.fn_new_watch()\nRETURNS void LANGUAGE plpgsql AS $f$\n${body}\n$f$;`
      )
        .bodies.filter((b) => SINK.test(b.body) && OWNER.test(b.body))
        .map((b) => b.name);
    for (const body of [
      `INSERT INTO public.notifications (user_id, type) SELECT c.owner_id, 'money_gone' FROM public.clubs c;`,
      `INSERT INTO notifications (user_id) SELECT user_id FROM public.ca_incident_recipients;`,
      `PERFORM public.fn_raise_notification(v, 'financial_incident', 't', 'm', '/', '{}');`,
      `PERFORM public.fn_send_message_once(smarter_private.reliability_owner_conversation(), a, b, c, 'text', d);`,
      `INSERT INTO public.push_outbox (recipient_user_id) SELECT recipient_user_id FROM public.bug_report_routing;`,
    ])
      expect(undeclared(made(body)), body).toEqual(['public.fn_new_watch']);
    for (const body of [
      `-- INSERT INTO public.notifications, for the owner_id\n SELECT 1;`,
      `PERFORM public.fn_ca_raise_drift_incident('x', 'unknown', 'critical', 'k'); SELECT owner_id FROM public.clubs;`,
      `INSERT INTO public.notifications (user_id) VALUES (NEW.player_id);`,
    ])
      expect(made(body), body).toEqual([]);
  });

  it('the promo audit files a finding and sends nothing', () => {
    const audit = newestFunctionText('fn_ca_promo_run_scheduled_leak_audit');
    expect(audit).not.toMatch(SINK);
    expect(audit).toContain("p_source => 'promo_job:untracked_leak'");
    expect(audit).toContain('PERFORM public.fn_ca_raise_drift_incident(');
  });

  it('the Monday close files a finding, sends nothing, and never says that it matches now', () => {
    for (const [name, source] of [
      ['weekly_close_record', "p_source => 'weekly-close:'||p_part"],
      ['fn_weekly_close_check_ran', "p_source => 'weekly-close:not_running'"],
    ]) {
      const body = newestFunctionText(name);
      expect(body, name).not.toMatch(SINK);
      expect(body, name).toContain(source);
      expect(body, name).not.toContain('Now Match');
    }
  });

  it('the Monday close is judged only when the union run of its week is complete', () => {
    expect(newestFunctionText('weekly_close_finished')).toContain("r.status = 'complete'");
    const payouts = newestFunctionText('weekly_close_check_payouts');
    expect(payouts).toContain(
      'IF NOT smarter_private.weekly_close_finished(p_union, p_period_end) THEN'
    );
    expect(payouts).not.toContain("interval '2 hours'");
    const tick = newestFunctionText('weekly_close_tick');
    for (const part of ['payouts', 'square_ups', 'square_up_delivery', 'agent_statements']) {
      const call = tick.indexOf(`weekly_close_record(u.id, e, '${part}'`);
      const gate = tick.lastIndexOf('IF v_finished AND', call);
      expect(gate, part).toBeGreaterThan(0);
      expect(tick.slice(gate, call), part).not.toContain('END IF;\n\n');
    }
  });

  it('no report repeats what the door held, or says that all is well', () => {
    expect(newestFunctionText('reliability_owner_hears')).toContain(
      'AND NOT smarter_private.ca_money_finding_is_held(i.id)'
    );
    for (const name of ['fn_ca_daily_attestation', 'fn_weekly_accounting_owner_summary_tick'])
      expect(newestFunctionText(name), name).not.toMatch(SINK);
  });

  it('the weekly close receipt waits for the close, the check and the gate, and never says that all is well', () => {
    const body = newestFunctionText('weekly_close_receipt');
    for (const waits of [
      'close_not_finished',
      'not_checked_yet',
      'a_difference_is_being_read_again',
    ])
      expect(body.indexOf(waits), waits).toBeGreaterThan(0);
    expect(body.indexOf('a_difference_is_being_read_again')).toBeLessThan(
      body.indexOf('INSERT INTO public.notifications')
    );
    expect(body).not.toMatch(/All-Clear|Needs Attention/i);
    expect(newestFunctionText('weekly_close_tick')).toContain(
      'PERFORM smarter_private.weekly_close_receipt(u.id, e);'
    );
  });
});
