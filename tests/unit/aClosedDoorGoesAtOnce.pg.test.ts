import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migration, type OwnerAlertRoute } from '../helpers/ownerAlertRoute';
import { installNewest } from '../helpers/newestFunctionText';
import {
  installHandWatch,
  installMoneyChecks,
  installResolvers,
  startAlertWriters,
} from '../helpers/alertWriters';

/**
 * WHAT KEEPS PEOPLE OUT GOES TO THE OWNER AT ONCE, on real isolated PostgreSQL, through the queue
 * and the route production uses. Signing in with Facebook, opening a table and signing in to Club
 * Commander were critical alerts that no page path knew, so the first he could hear was 8 AM.
 */
const MIGRATION = migration('_a_closed_door_goes_at_once_and_an_unlock_is_read_again.sql');
const VERSION = '20270101213000';
const TABLE = '/api/cron/table-socket-probe';
const COMMANDER = '/api/internal/login-bridge-probe';
const json = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

let db: OwnerAlertRoute;
beforeAll(() => {
  db = startAlertWriters('closed-door');
  installResolvers(db);
  installHandWatch(db);
  installMoneyChecks(db);
  db.sql(migration('_an_alert_never_holds_up_the_write_that_raised_it.sql'));
  db.sql(migration('_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql'));
  db.sql(migration('_a_money_alert_proves_itself_before_it_reaches_the_owner.sql'));
  // What the recount reads. Its own proof is tests/promo-unlock-rules.law.test.ts.
  db.sql(`CREATE TABLE IF NOT EXISTS public.rake_attributions (hand_id uuid, player_id uuid, club_id uuid, rake_amount numeric, created_at timestamptz);
    CREATE TABLE IF NOT EXISTS public.accounting_tournament_fee_sources (club_id uuid, player_id uuid, tournament_id uuid, charged_at timestamptz, source_charge_ledger_id uuid, rake_credit numeric);
    CREATE TABLE IF NOT EXISTS public.ca_promo_event_fee_consumption_receipts (club_id uuid, player_id uuid, charge_ledger_id uuid, entitlement_id uuid, earned_at timestamptz, gross_fee numeric);
    CREATE TABLE IF NOT EXISTS public.tournament_refund_entitlements (id uuid, tournament_id uuid);
    CREATE TABLE IF NOT EXISTS public.ca_promo_cash_hand_clocks (hand_id uuid, accepted_at timestamptz);
    CREATE TABLE IF NOT EXISTS public.hand_atomic_commits (hand_id uuid, committed_at timestamptz);
    ALTER TABLE public.tournaments ADD COLUMN IF NOT EXISTS started_at timestamptz;
    CREATE FUNCTION public.fn_ca_promo_fee_events(uuid, uuid, timestamptz, timestamptz) RETURNS TABLE (earned_at timestamptz, fee_credit numeric) LANGUAGE sql STABLE AS $$ SELECT now(), 0::numeric WHERE false $$;`);
  db.sql(installNewest('fn_ca_promo_recount_unlocks', VERSION));
}, 60_000);
afterAll(() => db?.stop());

let n = 0;
const raise = (source: string, alertname: string, payload: object, severity = 'critical') => {
  n += 1;
  db.sql(`INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload)
    VALUES ('${source}', 'door-${n}', '${alertname}', 'firing', '${severity}', ${json(payload)});
    CALL smarter_private.ca_owner_pages_drain();`);
};
const job = (jobname: string) =>
  raise('openclaw', 'OpenClawOperationalAlert', {
    jobname,
    message: `🚨 CRITICAL ${jobname} failed 3x`,
  });
const facebook = (failures: string[], failures_in_a_row?: number) =>
  raise('meta-oauth-canary', 'MetaOAuthCanaryFailed', { failures, failures_in_a_row });
/** What he was told, oldest first. */
const pages = () =>
  db
    .one(
      `SELECT COALESCE(string_agg(title || ' | ' || message, E'\x1e' ORDER BY created_at), '') FROM public.notifications WHERE data ->> 'kind' = 'locked_out'`
    )
    .split('\x1e')
    .filter(Boolean);
/** The three trials as the migration left them, a day later and with no alert in between. */
const aQuietDayLater = () =>
  db.sql(`UPDATE smarter_private.ca_owner_alert_trials SET firings = 0, unjudged = 0, last_firing_at = NULL, last_inbox_id = NULL,
      started_at = now() - interval '25 hours', first_started_at = now() - interval '25 hours' WHERE kind = 'locked_out';`);
beforeEach(() =>
  db.sql(`TRUNCATE smarter_private.ca_owner_pages, smarter_private.ca_owner_game_firings;
    DELETE FROM public.notifications; DELETE FROM smarter_private.ca_owner_page_outbox; DELETE FROM public.operational_alert_events;
    UPDATE public.ca_owner_page_state SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0, held_since_page = 0;`)
);
const everyDoor = () => {
  job(TABLE);
  job(COMMANDER);
  facebook(['auth_authorize_no_redirect:500'], 2);
};

describe('a closed door goes to him at once', () => {
  it('BEFORE: none of the three reached him', () => {
    everyDoor();
    expect(db.one('SELECT count(*) FROM public.notifications')).toBe('0');
    expect(db.one('SELECT count(*) FROM smarter_private.ca_owner_page_outbox')).toBe('0');
  });

  it('installs on the bodies production holds and sends nothing', () => {
    db.sql(MIGRATION);
    expect(db.one('SELECT count(*) FROM public.notifications')).toBe('0');
    expect(
      db.one(
        `SELECT string_agg(source || ' ' || alertname, ', ' ORDER BY alertname) FROM smarter_private.ca_owner_page_alerts() WHERE kind = 'locked_out'`
      )
    ).toBe(
      `meta-oauth-canary MetaOAuthCanaryFailed:sign-in, openclaw OpenClawOperationalAlert:${TABLE}, openclaw OpenClawOperationalAlert:${COMMANDER}`
    );
  });

  it('a new name is tried in silence for a day, and the day begins at the install', () => {
    const trials = (seen: string) =>
      db.one(
        `SELECT count(*) FROM smarter_private.ca_owner_alert_trials WHERE kind = 'locked_out' AND graduated_at IS NULL AND ${seen}`
      );
    expect(trials('firings = 0')).toBe('3');
    everyDoor();
    expect(pages()).toEqual([]);
    expect(trials('firings = 1')).toBe('3');
  });

  it('then each door is one message in plain words, the first time it closes, and one does not hold back another', () => {
    aQuietDayLater();
    everyDoor();
    const said = pages();
    expect(said).toHaveLength(3);
    expect(said[0]).toContain('could not open a table in Club Arena');
    expect(said[1]).toContain('could not sign in to Club Commander');
    expect(said[2]).toContain('could not sign in with Facebook');
    for (const page of said) {
      expect(page).toMatch(/^People May Not Be Able To Get In \| /);
      expect(page).not.toMatch(/\/api\/|Money Check|CRITICAL|OpenClaw|Canary/);
    }
    // The alert itself keeps its name, its text and its resolver.
    expect(
      db.one(
        `SELECT string_agg(DISTINCT alertname, ',' ORDER BY alertname) FROM public.operational_alert_events`
      )
    ).toBe('MetaOAuthCanaryFailed,OpenClawOperationalAlert');
  });

  it('one episode is one message, and nothing says it is over', () => {
    job(TABLE);
    db.sql(`UPDATE public.operational_alert_events SET delivery_count = delivery_count + 1, last_received_at = now();
      CALL smarter_private.ca_owner_pages_drain();`);
    // The same door again in the same hours is the same problem.
    job(TABLE);
    db.sql(
      `UPDATE public.operational_alert_events SET status = 'resolved'; CALL smarter_private.ca_owner_pages_drain();`
    );
    expect(pages()).toHaveLength(1);
  });

  it('a page that missed the queue is found with the same name', () => {
    db.sql(
      `ALTER TABLE public.operational_alert_events DISABLE TRIGGER zz_a_real_alert_reaches_the_owner;`
    );
    job(COMMANDER);
    db.sql(
      `ALTER TABLE public.operational_alert_events ENABLE TRIGGER zz_a_real_alert_reaches_the_owner;`
    );
    expect(pages()).toHaveLength(1);
  });

  it.each([
    ['the two callbacks', ['deauthorize_callback_cannot_check_signatures'], 2],
    ['a tag on the home page', ['missing_facebook_domain_verification_tag'], 2],
    ['one failure of signing in', ['meta_dialog_http_500'], 1],
    ['a run that does not say how often', ['meta_dialog_http_500'], undefined],
  ])('%s is not sent at once', (_what, failures, inARow) => {
    facebook(failures, inARow);
    expect(pages()).toEqual([]);
  });

  it('no other job, and no warning, is a closed door', () => {
    job('/api/cron/video-library-reels');
    raise('openclaw', 'OpenClawOperationalAlert', { jobname: TABLE }, 'warning');
    raise('somebody-else', 'OpenClawOperationalAlert', { jobname: TABLE });
    expect(pages()).toEqual([]);
  });
});
