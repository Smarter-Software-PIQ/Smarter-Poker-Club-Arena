import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { definitionIn } from './helpers/newestFunctionText';

/**
 * A money finding is read twice before it reaches the owner's phone, and a real
 * one is never lost on the way.
 *
 * tests/unit/aMoneyAlertProvesItself.pg.test.ts shows it on PostgreSQL.
 * Registry: docs/laws.d/tests-a-money-alert-proves-itself.md
 */
const root = resolve(__dirname, '..');
const dir = resolve(root, 'supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const at = files.findIndex((f) =>
  f.endsWith('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql')
);
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');
const sql = read(files[at]);
const later = files.slice(at + 1).map((f) => [f, read(f)] as const);
/** This file and every later one that writes the function whole. */
const bodies = (fn: string) =>
  [[files[at], sql] as const, ...later]
    .map(([name, text]) => [name, definitionIn(text, fn)] as const)
    .filter((b): b is readonly [string, string] => b[1] !== null);

describe('a money alert proves itself before it reaches the owner', () => {
  it('the door keeps its gate, and whoever rewrites it keeps the gate too', () => {
    const call = 'smarter_private.ca_money_page_gate(inc, p_kind, p_headline, p_senior_only)';
    expect(sql).toContain(call);
    for (const [name, text] of later) {
      const body = definitionIn(text, 'fn_ca_incident_notify');
      if (body) expect(body, `${name} lets a money finding page on one reading`).toContain(call);
      const drill = definitionIn(text, 'fn_ca_alert_route_drill');
      if (drill) expect(drill, name).toContain("'arm', 'a_money_alert_proves_itself'");
      const round = text.lastIndexOf('PROCEDURE smarter_private.ca_ten_second_round()\n');
      if (round > 0 && /CREATE OR REPLACE $/.test(text.slice(0, round)))
        for (const step of [
          'PERFORM smarter_private.ca_money_findings_overdue();',
          'CALL smarter_private.ca_money_findings_round();',
        ])
          expect(text.slice(round, text.indexOf('$procedure$;', round)), name).toContain(step);
    }
  });

  it('the gate runs inside the write that found the fault: it takes no lock and reads no check', () => {
    for (const [name, body] of bodies('ca_money_page_gate'))
      expect(body, name).not.toMatch(
        /FOR (UPDATE|SHARE)|advisory|\bUPDATE smarter|\bUPDATE public|ca_money_finding_read\(|pg_sleep/
      );
  });

  it('a gate or a reading that fails sends the finding', () => {
    for (const [name, body] of bodies('ca_money_page_gate'))
      expect(body.slice(body.lastIndexOf('EXCEPTION WHEN OTHERS')), name).toContain("'page', true");
    for (const [name, body] of bodies('ca_money_finding_decide'))
      expect(body, name).toContain("v_verdict text := 'page'");
  });

  it('the second reading is anchored to when it was found, and a person is known by who it is', () => {
    for (const [name, body] of bodies('ca_money_finding_read')) {
      expect(body, name).toContain("v_found - interval '75 minutes'");
      expect(body, name).not.toMatch(/now\(\) - interval '75 minutes'/);
    }
    for (const [name, body] of bodies('ca_money_finding_is_test_only'))
      expect(body, name).toContain('EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = i.id)');
  });

  it('what is large is written once', () => {
    for (const [name, text] of [[files[at], sql] as const, ...later])
      for (const fn of [
        'ca_money_page_gate',
        'ca_money_finding_decide',
        'ca_money_findings_again',
        'ca_money_finding_next',
      ])
        expect(definitionIn(text, fn) ?? '', `${name}: ${fn}`).not.toMatch(/\b1000\b/);
  });

  it('the money alerts that do not pass the door hold for minutes before they fire', () => {
    const rules = readdirSync(resolve(root, 'infra/monitoring'))
      .filter((f) => f.endsWith('.yml'))
      .map((f) => readFileSync(resolve(root, 'infra/monitoring', f), 'utf8'))
      .join('\n');
    for (const alert of [
      'UndeclaredTriggerOnAMoneyTable',
      'TournamentCompletedUnpaid',
      'SpinPrizeUnpaid',
    ]) {
      const rule = rules.slice(rules.indexOf(`- alert: ${alert}\n`)).split(/\n\s*- alert: /)[0];
      expect(Number(/^\s*for: (\d+)m$/m.exec(rule)?.[1]), alert).toBeGreaterThanOrEqual(2);
    }
  });
});
