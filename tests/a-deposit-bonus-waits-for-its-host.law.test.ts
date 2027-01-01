/**
 * Dan, 2026-12-22: the first deposit bonus "SHOULD BE 'HIDDEN' UNTIL APPROVED
 * BY THE CLUB OWNER", agents turn it on for their own downlines, a player's
 * press "AUTO CREATES THE TEXT MESSAGE" to that host's number, and "WHEN YOU
 * CLICK ANYWHERE ON ANY OF THE PROMOTIONS, IT NEEDS TO OPEN UP". The behaviour
 * is proved on PostgreSQL by tests/sql/promo-engine.sql (sections 0 and 5b);
 * this reads the LATEST definitions so a later migration cannot drop a rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261222191837')
  .sort()
  .map((f) => readFileSync(DIR + f, 'utf8').replace(/--[^\n]*/g, ''));
function latest(name: string): string {
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const found = sources.flatMap((s) => s.match(pattern) ?? []);
  expect(found.length, name).toBeGreaterThan(0);
  return found[found.length - 1].replace(/\s+/g, ' ');
}
const read = (path: string) => readFileSync(path, 'utf8');

it('hides a deposit bonus until its host is on, and caps it at the host figure', () => {
  const verdict = latest('smarter_private.promo_campaign_verdict');
  const rules = latest('smarter_private.promo_campaign_rules');
  expect(rules).toContain('promo_deposit_host(c.id, c.max_bonus, p_user, p_club, v_role)');
  expect(verdict).toContain(
    "IF NOT (v_host ->> 'on')::boolean THEN RETURN jsonb_build_object('state', 'hidden', 'reason', 'host_off'"
  );
  expect(rules).toContain('c.max_bonus, v_cap)');
  // Why it is hidden never leaves the server.
  expect(latest('public.fn_club_promo_claim')).toContain(
    "IF v ->> 'state' = 'hidden' THEN RETURN jsonb_build_object('state', 'hidden'); END IF;"
  );
  const host = latest('smarter_private.promo_deposit_host');
  // A downline player needs the club's switch and the agent's.
  expect(host).toContain('COALESCE(v_club.enabled, false) AND COALESCE(v_agent.enabled, false)');
  expect(host).toContain(
    'LEAST(p_max, COALESCE(v_club.max_bonus, p_max), COALESCE(v_agent.max_bonus, p_max))'
  );
});

it('a switch is never on without a number, and only a host can move it', () => {
  const all = sources.join('\n');
  expect(all).toMatch(
    /promo_deposit_host_on_has_a_number CHECK \(NOT enabled OR phone IS NOT NULL\)/
  );
  const door = latest('public.fn_club_promo_deposit_host');
  expect(door).toContain('fn_caller_session_is_live() IS NOT TRUE');
  expect(door).toContain(
    "IF v_scope IS NULL THEN RETURN jsonb_build_object('allowed', false); END IF;"
  );
  expect(door.indexOf('fn_ca_require_second_factor()')).toBeLessThan(
    door.indexOf('INSERT INTO smarter_private.promo_deposit_hosts')
  );
  expect(door).toContain('v_max > v_ceiling');
  expect(door).not.toContain('fn_promo_disburse');
  expect(all).toMatch(
    /REVOKE ALL ON FUNCTION public\.fn_club_promo_deposit_host\(uuid, jsonb\) FROM PUBLIC, anon;/
  );
});

it('a press on the card texts the host, and every promo opens on a press', () => {
  const words = read('src/lib/promoCampaigns.ts');
  expect(words).toContain('`sms:${c.contactPhone}${separator}body=${encodeURIComponent(words)}`');
  const card = read('src/components/lobby/PromoCampaignCard.tsx');
  // The text carries the Poker Alias, never the player number (Dan, 2026-12-25).
  expect(card).toContain('depositTextHref(c, pokerAlias)');
  expect(card).not.toContain('playerNumber');
  expect(words).not.toContain('I Am Player');
  expect(read('src/pages/PromotionsPage.tsx')).toContain(
    'pokerAlias={profileOwner === user.id ? pokerAlias : null}'
  );
  // The only time the card cannot be pressed is while its own claim is being paid.
  expect(card).toContain('disabled={busy && claim}');
  expect(card).toContain('setOpen(!open)');
  expect(read('src/pages/PromotionsPage.tsx')).toContain('className="promo-row__open"');
});
