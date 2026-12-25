-- Horse funding cases (20261223231017). Run by run.sh on a copy that has
-- 20261223203638 but not this migration, and again after it.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS t;
CREATE TABLE IF NOT EXISTS t.results (phase text, name text, got text, want text, ok boolean);
CREATE OR REPLACE FUNCTION t.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(p)::uuid $$;
CREATE OR REPLACE FUNCTION t.expect(p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $$ INSERT INTO t.results VALUES (current_setting('t.phase'), p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $$;
SELECT set_config('t.phase', :'phase', false);
-- p_n legs of p_amt on one route, one a second from p_at.
CREATE OR REPLACE FUNCTION t.batch(p_at timestamptz, p_from text, p_cat text, p_n integer, p_amt numeric) RETURNS void LANGUAGE sql AS $$
  -- A top-up goes to Horses; every other category goes to people.
  INSERT INTO public.profiles (id, is_horse) SELECT t.u(p_at::text || g), true FROM generate_series(1, p_n) g
   WHERE p_cat = 'horse_funding' ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
  SELECT p_from, t.u('hf'), 'player_wallet', t.u(p_at::text || g), p_amt, p_cat, t.u('c1'), p_at + g * interval '1 second'
    FROM generate_series(1, p_n) g $$;
-- One real run: tier, figure, first route, horse total, and freezes opened by it.
CREATE OR REPLACE FUNCTION t.outflow(p_at timestamptz) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; v text;
BEGIN
  -- A quiet run first, so each case opens its own episode.
  PERFORM public.fn_ca_money_tripwire(p_at - interval '1 day', false);
  SELECT count(*) INTO n FROM public.ca_emergency_money_freeze;
  PERFORM public.fn_ca_money_tripwire(p_at, false);
  SELECT tier || '/' || observed::bigint || '/' || (evidence -> 'by_route' -> 0 ->> 'category')
         || '/' || coalesce(((evidence ->> 'horse_funding_total')::numeric)::bigint::text, 'untold') INTO v
    FROM smarter_private.ca_money_tripwire_incidents WHERE signal = 'platform_outflow' AND last_seen_at = p_at;
  RETURN coalesce(v, 'silent') || '/' || ((SELECT count(*) FROM public.ca_emergency_money_freeze) - n)::text;
END $$;

SELECT t.batch('2027-01-04 12:00:00+00', 'club_treasury', 'horse_funding', 660, 3568);
SELECT t.expect('FUNDING the 2026-12-23 batch (2.35 million) raises an alert and does not freeze',
  t.outflow('2027-01-04 12:20:00+00'), 'alert/2354880/horse_funding/2354880/0');
SELECT t.expect('FUNDING the alert names the category and its amount',
  (SELECT (payload ->> 'summary') LIKE '%(top category horse_funding: 2354880.00 chips).' FROM public.operational_alert_events
    WHERE source = 'money-tripwire' AND payload ->> 'at' LIKE '2027-01-04%')::text, 'true');

SELECT t.batch('2027-01-07 12:00:00+00', 'club_treasury', 'horse_funding', 300, 3000);
SELECT t.expect('FUNDING a top-up under the alert tier stays silent', t.outflow('2027-01-07 12:20:00+00'), 'silent/0');

SELECT t.batch('2027-01-10 12:00:00+00', 'union_wallet', 'horse_funding', 700, 3000);
SELECT t.expect('FUNDING the same label from another house account still freezes',
  t.outflow('2027-01-10 12:20:00+00'), 'freeze/2100000/horse_funding/0/1');
SELECT public.fn_ca_emergency_money_freeze_clear('horse funding case finished') WHERE public.fn_ca_emergency_money_freeze_active();

SELECT t.batch('2027-01-13 12:00:00+00', 'club_treasury', 'horse_funding', 900, 3000);
SELECT t.batch('2027-01-13 12:00:00+00', 'club_treasury', 'club_bank_send', 700, 3000);
SELECT t.expect('FUNDING a real drain beside a larger top-up freezes, and the freeze names the drain',
  t.outflow('2027-01-13 12:20:00+00'), 'freeze/2100000/club_bank_send/2700000/1');
SELECT public.fn_ca_emergency_money_freeze_clear('horse funding case finished') WHERE public.fn_ca_emergency_money_freeze_active();

-- 20261224035139: the same alert carries the top categories, and a very large
-- top-up raises its own alert, still without a freeze.
SELECT t.batch('2027-01-16 12:00:00+00', 'club_treasury', 'horse_funding', 1000, 5200);
SELECT t.expect('FUNDING 5.2 million of top-ups alerts and does not freeze',
  t.outflow('2027-01-16 12:20:00+00'), 'alert/5200000/horse_funding/5200000/0');
SELECT t.expect('FUNDING that top-up also raises the velocity alert, at the alert tier',
  (SELECT tier || '/' || observed::bigint FROM smarter_private.ca_money_tripwire_incidents
    WHERE signal = 'horse_funding_velocity' AND last_seen_at = '2027-01-16 12:20:00+00'), 'alert/5200000');
SELECT t.expect('FUNDING the outflow alert carries its top categories',
  (SELECT evidence -> 'top_categories' -> 0 ->> 'category' FROM smarter_private.ca_money_tripwire_incidents
    WHERE signal = 'platform_outflow' AND last_seen_at = '2027-01-16 12:20:00+00'), 'horse_funding');

-- 20261225162755: the label alone proves nothing. The same money, label and
-- route as a real top-up, paid to people, is a drain.
SELECT t.batch('2027-02-10 12:00:00+00', 'club_treasury', 'horse_funding', 700, 3000);
UPDATE public.profiles SET is_horse = false WHERE id IN
  (SELECT to_entity_id FROM public.chip_ledger WHERE created_at BETWEEN '2027-02-10 12:00:00+00' AND '2027-02-10 12:20:00+00');
SELECT t.expect('FUNDING a payout to people labelled horse_funding freezes',
  t.outflow('2027-02-10 12:20:00+00'), 'freeze/2100000/horse_funding/0/1');
SELECT public.fn_ca_emergency_money_freeze_clear('horse funding case finished') WHERE public.fn_ca_emergency_money_freeze_active();
SELECT t.expect('FUNDING the freeze says that route did not go to Horses',
  (SELECT evidence -> 'by_route' -> 0 ->> 'to_horses' FROM smarter_private.ca_money_tripwire_incidents
    WHERE signal = 'platform_outflow' AND last_seen_at = '2027-02-10 12:20:00+00'), 'false');
