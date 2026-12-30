/**
 * A PROMO PAYS WHAT IT SHOWS, OR IT IS NOT SHOWN.
 *
 * Until 2026-12-22 the Promotions page listed offers whose Claim wrote a row
 * and paid nobody, because the offer and its payment lived in different
 * places. The behaviour is proved on PostgreSQL by tests/sql/promo-engine.sql
 * (required CI) and on production's schema by the 20261222191837 rehearsal;
 * this reads the LATEST definitions so a later migration cannot drop a rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= '20261222191837')
  .sort()
  .map((f) => readFileSync(DIR + f, 'utf8').replace(/--[^\n]*/g, ''));
function versions(name: string): string[] {
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  const found = sources.flatMap((s) => s.match(pattern) ?? []);
  expect(found.length, name).toBeGreaterThan(0);
  return found.map((body) => body.replace(/\s+/g, ' '));
}
const latest = (name: string): string => versions(name).at(-1)!;
const claim = () => latest('public.fn_club_promo_claim');
const pay = () => latest('smarter_private.promo_campaign_pay');
const verdict = () => latest('smarter_private.promo_campaign_verdict');
/** The rules behind the verdict since 20261224201802; nothing else may read them. */
const rules = () => latest('smarter_private.promo_campaign_rules');

it('the card and the claim read one verdict, and one function moves the chips', () => {
  expect(latest('smarter_private.promo_campaigns_for')).toContain(
    'promo_campaign_verdict(c, p_user, p_club)'
  );
  expect(claim()).toContain('promo_campaign_verdict(c, v_actor, p_club_id)');
  expect(latest('public.fn_club_promo_ready')).toContain('promo_campaigns_for(v_actor, p_club_id)');
  expect(pay()).toContain('fn_promo_disburse(');
  for (const door of [claim(), latest('public.fn_club_promo_engine')]) {
    expect(door).not.toContain('fn_promo_disburse');
    expect(door).not.toMatch(/UPDATE public\.(club_members|union_wallets|clubs)/);
  }
});

it('holds the campaign before it judges, and pays under the claim own retry key', () => {
  expect(claim().indexOf('FOR UPDATE NOWAIT')).toBeGreaterThan(0);
  expect(claim().indexOf('FOR UPDATE NOWAIT')).toBeLessThan(
    claim().indexOf('promo_campaign_verdict(')
  );
  expect(pay()).toMatch(/fn_promo_disburse\([^;]*k\.club_id, k\.id\);/);
  expect(pay().indexOf('promo_campaign_left(c) < k.amount')).toBeLessThan(
    pay().indexOf('fn_promo_disburse(')
  );
  const all = sources.join('\n');
  for (const index of [
    'promo_claims_once_per_player',
    'promo_claims_once_per_phone',
    'promo_claims_once_per_deposit',
  ]) {
    expect(all).toMatch(new RegExp(`CREATE UNIQUE INDEX ${index}`));
    expect(all).not.toMatch(new RegExp(`DROP INDEX[^;]*${index}`));
  }
});

it('a deposit bonus waits for the take-back window and counts only what was kept', () => {
  const v = rules();
  expect(verdict()).toContain('promo_campaign_rules(c, p_user, p_club)');
  expect(v).toContain('v_dep.reversible_until');
  expect(v).toContain("'state', 'waiting'");
  expect(v).toContain('GREATEST(v_kept, 0) * c.match_percent / 100');
  expect(v).toContain('v_dep.created_at < c.starts_at');
  expect(v).toContain('c.max_bonus');
});

it('never reads horse identity, never runs on a timer, and is not a player role to call', () => {
  const all = sources.filter((s) => s.includes('promo_campaign')).join('\n');
  // The shared play-through notices are the only functions a promo migration also
  // carries that name horses, and only to skip their own notice, as they did
  // before it. A horse's claim sends the engine's notice instead, so every
  // player still gets exactly one. Nothing about an offer or a payment does.
  const skip = "COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false";
  expect(latest('public.fn_low_chips_candidates')).not.toContain('fn_promo_disburse');
  const rest = [
    'public.fn_ca_promo_emit_notice',
    'public.fn_ca_promo_notice_profit_unlocked',
    'public.fn_ca_promo_plinko_notice',
  ].reduce(
    (text, name) => {
      const body = latest(name);
      expect(body.replace(/\s/g, '').split('is_horse'), name).toHaveLength(2);
      expect(body.replace(/\s/g, ''), name).toContain(skip.replace(/\s/g, ''));
      // Every version of the notice, not only the newest one, is set aside.
      return versions(name).reduce((left, version) => left.replace(version, ''), text);
    },
    // The expiry warning skips a horse's unread row, low-chips skips horses (no mailbox), and the
    // owner report counts people; none of them pays.
    [
      'public.fn_ca_promo_send_expiry_reminders',
      'public.fn_ca_promo_roi_summary',
      'public.fn_low_chips_candidates',
    ].reduce(
      (text, name) => versions(name).reduce((left, version) => left.replace(version, ''), text),
      all.replace(/\s+/g, ' ')
    )
  );
  expect(rest).not.toMatch(/is_horse/);
  expect(all).not.toMatch(/cron\.schedule[^;]*promo_campaign/);
  expect(all).toMatch(
    /REVOKE ALL ON FUNCTION[\s\S]*promo_campaign_pay\(uuid\)[\s\S]*FROM PUBLIC, anon, authenticated, service_role;/
  );
});

it('the page has no claim that cannot pay', () => {
  const page = readFileSync('src/pages/PromotionsPage.tsx', 'utf8');
  expect(page).not.toContain('claimPromotion');
  expect(page).not.toContain('promotion_claims');
  const lead = readFileSync('src/components/lobby/ClubPromotions.tsx', 'utf8');
  expect(lead.indexOf('lead.map(card)')).toBeLessThan(lead.indexOf('aria-label="Ready For You"'));
});

it('no word or icon sits on a promo painting', () => {
  // Dan, 2026-12-22: "MAKE SURE IMAGES AREN'T OVERLAPPING OTHER IMAGES".
  const css = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');
  expect(css).toMatch(/'art art art'\s+'name name name'\s+'icon text go'/);
});
