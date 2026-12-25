/**
 * LAW - A CASHIER READ ANSWERS FOR WHAT IT READ (2026-12-22)
 *
 * Four functions answered about something they had not read, or read more than
 * they answered about. Migration 20261222035517 fixed each at its line; this
 * keeps the newest definition of each on that side, whoever writes it next.
 * Behaviour is proved on PostgreSQL by
 * scripts/ci/fixtures/agent-data-boundary/transfer-controls-contract.py.
 *
 * Registry: docs/laws.d/a-cashier-read-answers-for-what-it-read.md
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const newest = (name: string): string => {
  const head = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+(?:public\\.)?${name}\\s*\\(`,
    'i'
  );
  const text = migrationText(
    migrationNames()
      .filter((file) => head.test(migrationText(file)))
      .at(-1)!
  );
  const from = text.slice(text.search(head));
  const quote = /\bas\s+(\$\w*\$)/i.exec(from)!;
  const start = quote.index + quote[0].length;
  return from.slice(start, from.indexOf(quote[1], start)).replace(/\s+/g, ' ');
};

describe('a cashier read answers for what it read', () => {
  it('refuses a member move only when that move changed, never for the rest of the club', () => {
    const body = newest('fn_preview_club_assignment');
    const token = body.slice(
      body.indexOf('SELECT md5('),
      body.indexOf('RETURN jsonb_build_object(')
    );
    expect(token).toContain('INTO fingerprint FROM involved i JOIN public.club_members m');
    expect(body).toContain(
      'involved AS (SELECT user_id FROM below UNION SELECT user_id FROM above)'
    );
  });

  it('prints an empty wallet as zero when there is no agents or membership row', () => {
    const body = newest('fn_my_wallet_ledger');
    const read = body.indexOf('from agents a');
    for (const wallet of ['v_chips', 'v_agent_wallet', 'v_promo_wallet']) {
      expect(body.indexOf(`${wallet} := coalesce(${wallet}, 0);`)).toBeGreaterThan(read);
    }
  });

  it('looks for a duplicate dispute in the same club only', () => {
    expect(newest('fn_dispute_submit_receipt_core_20261006')).toContain(
      'AND d.target_id = p_target_id AND d.club_id = p_club_id'
    );
  });

  it('limits a statement by accounting days, not elapsed hours', () => {
    const body = newest('fn_cashier_statement_filters');
    expect(body).toContain("(p_to AT TIME ZONE 'America/Los_Angeles') - (p_from AT TIME ZONE");
    expect(body).not.toContain("p_to - p_from > interval '92 days'");
  });
});
