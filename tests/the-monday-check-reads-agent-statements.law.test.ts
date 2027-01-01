import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clubSideRow,
  paymentReportLine,
} from '../src/components/messenger/dock/invoiceDisplay.mjs';

// Owner, 2026-12-31. The Monday close check compared payouts and union
// square-ups with the books and never looked at agent statements: 53 agents
// went without one for the week of Dec 21 and nothing said so.
const dir = resolve(process.cwd(), 'supabase/migrations');
const files = readdirSync(dir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

function newestBody(name: string): string {
  const head = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\s*\\(`,
    'i'
  );
  for (const file of [...files].reverse()) {
    const sql = readFileSync(resolve(dir, file), 'utf8');
    const at = sql.search(head);
    if (at === -1) continue;
    const rest = sql.slice(at);
    const tag = rest.match(/AS\s+(\$[a-z_]*\$)/i)![1];
    const from = rest.indexOf(tag) + tag.length;
    return rest.slice(from, rest.indexOf(tag, from));
  }
  throw new Error(`${name} is not defined in any migration`);
}

describe('the Monday check reads agent statements', () => {
  it('runs every week from the first one every agent is due, at 10 AM', () => {
    const tick = newestBody('smarter_private.weekly_close_tick');
    expect(tick).toMatch(
      /p_now >= v_due \+ interval '6 hours' AND e >= timestamptz '2027-01-04 08:00:00\+00' THEN\s+r := smarter_private\.weekly_close_check_agent_statements\(u\.id, e\);/
    );
    expect(tick).toContain("'agent_statements', r, p_send");
  });

  it('names a missing, unreadable or wrong statement, and an unwritten week', () => {
    const check = newestBody('smarter_private.weekly_close_check_agent_statements');
    for (const finding of [
      'agent_statements_not_written',
      'agent_statement_not_delivered',
      'agent_statement_unreadable',
      'agent_statement_lines_differ',
      'agent_statement_receipts_differ',
    ])
      expect(check).toContain(`'${finding}'`);
    expect(check).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });
});

describe('a release-test account decides no real cash-out', () => {
  for (const door of ['fn_cashout_approve_v2', 'fn_cashout_release_v2'])
    it(`${door} refuses before the money function is called`, () => {
      const body = newestBody(`public.${door}`);
      const guard = body.indexOf(
        'smarter_private.test_identity_in_real_club(auth.uid(),p_club_id)'
      );
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(body.indexOf('fn_cashier_cashout_transition'));
    });

  it('a player still takes back their own request', () => {
    expect(newestBody('public.fn_cashout_release_v2')).toContain('c.player_id=auth.uid()');
  });
});

describe('a union invoice in a chat is the club copy', () => {
  it('offers nothing that decides a payment, even to a person who also runs the union', () => {
    const row = clubSideRow({
      kind: 'union',
      can_mark_paid: true,
      receipts: [{ receipt_id: 'r', can_correct: true }],
    });
    expect(row.can_mark_paid).toBe(false);
    expect(row.receipts[0].can_correct).toBe(false);
    expect(row.decide_in_issuer_folder).toBe(true);
    const bill = { kind: 'credit', can_mark_paid: true };
    expect(clubSideRow(bill)).toBe(bill);
  });

  it('says who reported a payment and never calls it paid', () => {
    expect(paymentReportLine({ amount: 40, by_name: 'Ace' })).toBe('Ace Reported 40.00 Chips Sent');
  });
});
