/**
 * Dan, 2026-12-24: finish, wire and harden the Promotions page. A player's Text
 * Now opens a private SMS draft, a used-up budget says when it comes
 * back, a claim sends one notice, and the results compare against players who
 * were never shown the offer. Behaviour is proved on PostgreSQL, with real
 * sessions racing, by scripts/ci/test-promo-engine.py; this reads the LATEST
 * definitions so a later migration cannot drop a rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261222012853')
  .sort();
const sources = files.map((f) => readFileSync(DIR + f, 'utf8').replace(/--[^\n]*/g, ''));
function latest(name: string): string {
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const found = sources.flatMap((s) => s.match(pattern) ?? []);
  expect(found.length, name).toBeGreaterThan(0);
  return found[found.length - 1].replace(/\s+/g, ' ');
}
const DOORS = [
  'claim',
  'engine',
  'deposit_host',
  'opened',
  'deposit_request',
  'deposit_requests',
  'results',
  'recent_payouts',
].map((n) => `public.fn_club_promo_${n}`);

it('every door asks who is calling and whether that session is live', () => {
  for (const door of DOORS) {
    const body = latest(door);
    expect(body, door).toContain('v_actor uuid := auth.uid()');
    expect(body, door).toContain('fn_caller_session_is_live() IS NOT TRUE');
  }
});

it('a used-up week says when it returns instead of vanishing', () => {
  const rules = latest('smarter_private.promo_campaign_rules');
  expect(rules).toContain('IF v_left < v_cap THEN RETURN smarter_private.promo_campaign_gone(');
  expect(latest('smarter_private.promo_campaign_gone')).toContain("'resets_at'");
});

it('a claim sends one notice, and a notice never decides the payment', () => {
  const pay = latest('smarter_private.promo_campaign_pay');
  expect(pay).toContain('IF NOT v_told THEN INSERT INTO public.notifications');
  expect(pay.indexOf("SET state = 'paid'")).toBeLessThan(pay.indexOf('promo_budget_tell('));
  expect(latest('public.fn_ca_promo_emit_notice')).toContain(
    "set_config('app.promo_campaign_told','1',true)"
  );
});

it('both deposit bonuses share one path, one switch and one deposit rule', () => {
  const rules = latest('smarter_private.promo_campaign_rules');
  expect(rules).toContain("v_deposit boolean := c.kind IN ('deposit_match', 'deposit_reload')");
  // This deposit less what left since, never topped up by an earlier deposit.
  expect(rules).toContain('v_kept := v_dep.amount - v_out;');
  expect(rules).toContain("promo_cashed_out(p_user, v_dep.created_at - interval '7 days')");
  // Every club the player has been in, not only this one.
  expect(latest('smarter_private.promo_cashed_out')).not.toContain('p_club');
  expect(latest('public.fn_club_promo_engine')).toContain('A Reload Bonus Is Already Running');
  expect(sources.join('\n')).toMatch(
    /promo_deposit_hosts_pkey PRIMARY KEY \(club_id, scope, host_id\)/
  );
});

it('a request keeps no phone number and invents no status', () => {
  const read = latest('public.fn_club_promo_deposit_requests');
  expect(read).not.toMatch(/phone/i);
  expect(read).toContain('smarter_private.promo_deposits(q.user_id)');
  const table = sources
    .join('\n')
    .match(/CREATE TABLE smarter_private\.promo_deposit_requests \([\s\S]*?\n\);/)![0];
  expect(table).not.toMatch(/phone|status/i);
  expect(latest('public.fn_club_promo_recent_payouts')).not.toMatch(/display_name|player_number/);
});

it('counting a page view can never fail the page', () => {
  expect(latest('public.fn_club_promo_offer_tap')).toMatch(
    /BEGIN PERFORM smarter_private\.promo_page_opened\([^)]*\); EXCEPTION WHEN OTHERS THEN RAISE WARNING/
  );
});

it('the winnings play through on the card is the one the cashout enforces', () => {
  const shown = /SELECT (\d+)::numeric/.exec(
    latest('smarter_private.promo_winnings_play_through')
  )![1];
  const enforced = /v_winnings_target := round\(v_winnings \* (\d+), 2\)/.exec(
    latest('public.fn_ca_promo_shared_fee_state_live')
  )![1];
  expect(shown).toBe(enforced);
});

it('nothing here runs on a schedule', () => {
  const mine = sources[files.findIndex((f) => f.startsWith('20261224201802'))];
  expect(mine).not.toMatch(/cron\./);
  expect(mine).not.toMatch(/LOCK TABLE/i);
});

it('opening a draft never creates a platform deposit request', () => {
  for (const path of [
    'src/components/lobby/PromoCampaignCard.tsx',
    'src/components/lobby/ClubPromotions.tsx',
    'src/components/games/DiamondBustPrompt.tsx',
    'src/lib/clubPromoReady.ts',
    'src/lib/promoCampaigns.ts',
    'src/hooks/useFirstDepositOffer.ts',
  ]) {
    expect(readFileSync(path, 'utf8'), path).not.toMatch(
      /recordDepositRequest|fn_club_promo_deposit_request\b/
    );
  }
});
