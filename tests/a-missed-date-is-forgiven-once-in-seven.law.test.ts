/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - A MISSED DATE IS FORGIVEN ONCE IN SEVEN
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Owner-approved 2026-12-22. VIP and the free first week have one missed
 * check-in date forgiven in any 7 dates. Anyone else can buy a streak shield.
 *
 *   1. The price is a column of the versioned reward terms. No function body
 *      and no client file spells it, and terms without one have no protection.
 *   2. The migration that built it switched nothing on.
 *   3. The button and the purchase read one decision, daily_v1_shield_offer.
 *   4. The purchase looks for its receipt before it decides anything, and
 *      debits through deduct_diamonds.
 *   5. A forgiven date is written to its own table, never to the journal of
 *      dates that are paid.
 *   6. A World Hub visit that can ask waits only while the shield offer covers
 *      yesterday and nothing is paid today. Every other visit settles at once.
 *   7. A question left unanswered is settled by the next visit or check-in in
 *      either app, for its own date. Only a date written down as waiting is.
 *
 * scripts/ci/test-streak-protection-postgres.mjs runs the rules on PostgreSQL.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223120522_a_missed_check_in_date_can_be_forgiven_once_in_seven.sql';
const code = (s: string) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ');
const sql = code(migrationText(NAME));
const body = (name: string) => {
  const from = sql.indexOf(`FUNCTION ${name}(`);
  expect(from, name).toBeGreaterThan(-1);
  return sql.slice(from, sql.indexOf('$function$;', from));
};

describe('a missed date is forgiven once in seven', () => {
  it('keeps the price in the terms, and installs without one', () => {
    expect(sql).toContain('ADD COLUMN streak_shield_price integer CHECK (streak_shield_price > 0)');
    expect(sql).not.toMatch(/INSERT INTO smarter_private\.daily_v1_reward_terms/);
    expect(body('smarter_private.daily_v1_forgives')).toMatch(/streak_shield_price IS NULL/);
    expect(body('smarter_private.trivia_vip_freeze_is_due')).toMatch(
      /streak_shield_price IS NOT NULL/
    );
    expect(body('public.fn_protect_my_streak')).not.toMatch(/\b25\b/);
    const cards = resolve(__dirname, '../src/components/member-rewards');
    for (const file of readdirSync(cards)) {
      expect(readFileSync(join(cards, file), 'utf8'), file).not.toMatch(/25 Diamonds/);
    }
  });

  it('decides once for the button and the purchase', () => {
    expect(body('public.fn_protect_my_streak')).toContain(
      'offer := smarter_private.daily_v1_shield_offer(u,d)'
    );
    expect(body('smarter_private.daily_v1_protection')).toContain(
      'smarter_private.daily_v1_shield_offer(u,d) AS offer'
    );
  });

  it('answers a repeated request before it decides or debits', () => {
    const buy = body('public.fn_protect_my_streak');
    const at = (text: string) => {
      expect(buy, text).toContain(text);
      return buy.indexOf(text);
    };
    expect(at('pg_advisory_xact_lock')).toBeLessThan(at('s.request_id=p_request_id'));
    expect(at('s.request_id=p_request_id')).toBeLessThan(at('daily_v1_shield_offer(u,d)'));
    expect(at('daily_v1_shield_offer(u,d)')).toBeLessThan(at('public.deduct_diamonds('));
    expect(at('public.deduct_diamonds(')).toBeLessThan(at('INSERT INTO'));
  });

  it('asks before a World Hub visit restarts the streak, and only then', () => {
    const asks = code(
      migrationText('20261223132355_a_hub_visit_asks_before_it_restarts_a_streak.sql')
    );
    const waits = asks.slice(asks.indexOf('FUNCTION smarter_private.daily_v1_waits_for_choice('));
    expect(waits.slice(0, waits.indexOf('$function$;'))).toMatch(
      /NOT EXISTS\(.*j\.diamonds>0 OR j\.funding_reason IS NOT NULL.*daily_v1_shield_offer\(u,d\)->>'covers'/
    );
    expect(asks).toContain(
      "IF p_answer IS NOT DISTINCT FROM 'can_ask' AND smarter_private.daily_v1_waits_for_choice(u,d) THEN INSERT INTO smarter_private.daily_v1_waiting_checkins(user_id,reward_date) VALUES(u,d) ON CONFLICT DO NOTHING; ELSE PERFORM smarter_private.daily_v1_settle_checkin(u,d,'hub')"
    );
    expect(asks).toContain(
      "IF p_action IN ('visit','claim') THEN PERFORM smarter_private.daily_v1_settle_waited(u); END IF;"
    );
    const waited = asks.slice(asks.indexOf('FUNCTION smarter_private.daily_v1_waited('));
    expect(waited.slice(0, waited.indexOf('$function$;'))).toMatch(
      /EXISTS\(SELECT FROM smarter_private\.daily_v1_waiting_checkins w .*AND NOT EXISTS\(.*j\.diamonds>0/
    );
    expect(asks).toContain("'waitsForChoice',smarter_private.daily_v1_waits_for_choice(u,d)");
  });

  it('never writes a forgiven date into the paid journal, here or later', () => {
    expect(sql).not.toMatch(/INSERT INTO smarter_private\.daily_v1_days/);
    const offenders = migrationNames()
      .filter((name) => name > NAME)
      .filter((name) => {
        const text = code(migrationText(name));
        const streak = text.split('FUNCTION smarter_private.daily_v1_streak_day(')[1];
        return streak !== undefined && !/daily_v1_forgiven_dates/.test(streak);
      });
    expect(offenders).toEqual([]);
  });
});
