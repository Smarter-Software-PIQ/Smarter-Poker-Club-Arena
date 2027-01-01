-- Replay cases (20261224171347): what the tripwire would have said about money
-- that has already moved, read by the gate every later rule must pass, and the
-- evidence the owner reads before clearing a freeze. Run by run.sh on a copy of
-- its own, because the gate reads the moments the alarm tripped in the 30 days before now.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS t;
CREATE TABLE IF NOT EXISTS t.results (phase text, name text, got text, want text, ok boolean);
CREATE FUNCTION t.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(p)::uuid $$;
CREATE FUNCTION t.expect(p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $$ INSERT INTO t.results VALUES ('after', p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $$;
CREATE FUNCTION t.batch(p_at timestamptz, p_club text, p_cat text, p_n integer, p_amt numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.profiles (id, is_horse) SELECT t.u(p_club || p_cat || g), true FROM generate_series(1, p_n) g
   WHERE p_cat = 'horse_funding' ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
  SELECT 'club_treasury', t.u(p_club), 'player_wallet', t.u(p_club || p_cat || g), p_amt, p_cat, t.u(p_club), p_at
    FROM generate_series(1, p_n) g $$;
CREATE FUNCTION t.gate() RETURNS text LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  r := public.fn_ca_money_tripwire_replay_gate(0);
  RETURN 'installs, ' || (r ->> 'would_alert') || ' alert, ' || (r ->> 'would_freeze') || ' freeze';
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN split_part(SQLERRM, ':', 1);
END $$;
-- The evidence as one signed-in person sees it.
CREATE FUNCTION t.evidence(p_who text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', t.u(p_who), 'role', 'authenticated')::text, false);
  r := public.fn_ca_emergency_money_freeze_evidence();
  PERFORM set_config('request.jwt.claims', '{}', false);
  RETURN r;
END $$;
INSERT INTO public.profiles (id, role) VALUES (t.u('replay-owner'), 'god'), (t.u('replay-player'), 'player');
-- Anchor all relative day offsets to a single hour captured once at script start so
-- crossing a top-of-hour (:00) boundary during the slow-disk pg_sleep cannot shift
-- t.h(6)/t.h(7) by an hour between seeding chip_ledger and running EVIDENCE checks.
CREATE TABLE t.clock (base_hour timestamptz NOT NULL);
INSERT INTO t.clock VALUES (date_trunc('hour', now()));
CREATE FUNCTION t.h(p_days integer) RETURNS timestamptz LANGUAGE sql STABLE AS
  $$ SELECT base_hour - make_interval(days => p_days) FROM t.clock LIMIT 1 $$;

-- A moment the alarm tripped, as the live run records it.
CREATE FUNCTION t.tripped(p_at timestamptz, p_peak numeric) RETURNS void LANGUAGE sql AS $$
  INSERT INTO smarter_private.ca_money_tripwire_incidents
    (signal, subject, episode_key, tier, opened_at, last_seen_at, resolved_at, observed, peak, threshold, evidence)
  VALUES ('platform_outflow', 'replay-seed', 'replay-seed:' || p_at, 'alert', p_at, p_at, p_at, p_peak, p_peak, 1000000, '{}') $$;

SELECT t.expect('REPLAY-GATE an empty history installs', t.gate(), 'installs, 0 alert, 0 freeze');
-- A schema-only copy: the alarm is off and no chip has ever moved. Nothing to replay, and it says so.
BEGIN;
UPDATE smarter_private.ca_money_tripwire_settings SET value = 0 WHERE key = 'enabled';
SELECT t.gate() || '/' || (public.fn_ca_money_tripwire_replay() ->> 'refused_reason') AS bare \gset
ROLLBACK;
SELECT t.expect('REPLAY-GATE a copy with no ledger and the alarm off installs, and never calls the replay clean',
  :'bare', 'installs, 0 alert, 0 freeze/alarm_off');

-- The 2026-12-23 burst: one instant per club, 329 and 331 horses, the two real totals.
SELECT t.batch(t.h(6) + interval '43 minutes', 'burst-a', 'horse_funding', 329, 3728.32);
SELECT t.batch(t.h(6) + interval '44 minutes 36 seconds', 'burst-b', 'horse_funding', 331, 3409.50);
SELECT t.tripped(t.h(6) + interval '46 minutes', 2355161.78);
SELECT t.expect('REPLAY-GATE the 2026-12-23 burst (660 horses, 2.35 million) alerts and would not freeze',
  t.gate(), 'installs, 1 alert, 0 freeze');
SELECT t.expect('REPLAY-GATE the replay says how large the burst was',
  (public.fn_ca_money_tripwire_replay() ->> 'largest_outflow_with_horse_funding'), '2355161.78');
SELECT t.expect('REPLAY-GATE the replay names no account',
  (public.fn_ca_money_tripwire_replay()::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-')::text, 'false');

-- Where chips have moved, an alarm that is switched off proves nothing.
BEGIN;
UPDATE smarter_private.ca_money_tripwire_settings SET value = 0 WHERE key = 'enabled';
SELECT t.gate() AS switched_off \gset
ROLLBACK;
SELECT t.expect('REPLAY-GATE with money in the ledger and the alarm off, no rule can install',
  :'switched_off', 'MONEY_TRIPWIRE_REPLAY_ALARM_OFF');

-- The rule that froze the platform: a top-up counts toward the freeze.
BEGIN;
DELETE FROM smarter_private.ca_money_tripwire_excluded_categories WHERE category = 'horse_funding';
SELECT t.gate() AS regressed \gset
ROLLBACK;
SELECT t.expect('REPLAY-GATE a rule that would have frozen that burst cannot install',
  :'regressed', 'MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE');

-- A real drain: the same size through a route nobody registered.
SELECT t.batch(t.h(7) + interval '20 minutes', 'drain', 'club_bank_send', 1000, 2500);
SELECT t.expect('REPLAY-GATE a real drain of 2.5 million still freezes in the replay',
  (SELECT (r ->> 'would_freeze') || '/' || (SELECT string_agg(h ->> 'top_category', ',') FROM jsonb_array_elements(r -> 'hits') h WHERE h ->> 'tier' = 'freeze')
     FROM public.fn_ca_money_tripwire_replay() r), '1/club_bank_send');
SELECT t.tripped(t.h(7) + interval '30 minutes', 2500000);
SELECT t.expect('REPLAY-GATE the gate stops until the drain is declared',
  t.gate() || '/' || (public.fn_ca_money_tripwire_replay_gate(1) ->> 'would_freeze'), 'MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE/1');
SELECT t.expect('REPLAY-GATE replaying writes no run, incident, alert or freeze',
  (SELECT count(*) FROM smarter_private.ca_money_tripwire_runs) || '/' || (SELECT count(*) FROM smarter_private.ca_money_tripwire_incidents WHERE subject <> 'replay-seed')
  || '/' || (SELECT count(*) FROM public.operational_alert_events) || '/' || (SELECT count(*) FROM public.ca_emergency_money_freeze), '0/0/0/0');
SELECT t.expect('REPLAY-GATE no browser role can run either function',
  (has_function_privilege('authenticated', 'public.fn_ca_money_tripwire_replay(timestamptz, integer, integer)', 'EXECUTE')
   OR has_function_privilege('anon', 'public.fn_ca_money_tripwire_replay(timestamptz, integer, integer)', 'EXECUTE')
   OR has_function_privilege('authenticated', 'public.fn_ca_money_tripwire_replay_gate(integer)', 'EXECUTE')
   OR has_function_privilege('anon', 'public.fn_ca_money_tripwire_replay_gate(integer)', 'EXECUTE'))::text, 'false');

-- A slow disk: every moment costs 1.2 seconds. The gate still answers, says what
-- it did not read, and never starts a moment it has no time for.
BEGIN;
SELECT t.tripped(t.h(d), d) FROM generate_series(8, 27) d;
ALTER FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) RENAME TO fn_ca_money_tripwire_fast;
CREATE FUNCTION public.fn_ca_money_tripwire(p_at timestamptz, p_dry_run boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN PERFORM pg_sleep(1.2); RETURN public.fn_ca_money_tripwire_fast(p_at, p_dry_run); END $$;
SELECT clock_timestamp() AS slow_from \gset
SELECT (r ->> 'moments') || '/' || (r ->> 'moments_not_read') AS slow_read FROM public.fn_ca_money_tripwire_replay_gate(1) r \gset
SELECT (clock_timestamp() - :'slow_from'::timestamptz < interval '4 seconds')::text AS slow_quick \gset
ROLLBACK;
SELECT t.expect('REPLAY-GATE on a slow disk it reads two moments of 23, says so, and answers in time',
  :'slow_read' || '/' || :'slow_quick', '2/21/true');

-- The evidence behind a freeze.
DELETE FROM smarter_private.ca_money_tripwire_incidents WHERE subject = 'replay-seed';
SELECT t.expect('EVIDENCE nothing has frozen: no freeze, no evidence',
  (SELECT (r ->> 'open') || '/' || coalesce(r ->> 'freeze', 'none') || '/' || coalesce(r ->> 'evidence', 'none') FROM t.evidence('replay-owner') r), 'false/none/none');
SELECT public.fn_ca_money_tripwire(t.h(7) + interval '30 minutes', false);
SELECT t.expect('EVIDENCE the owner sees the amount, category, route and recipients of a drain',
  (SELECT concat_ws('/', r ->> 'open', r -> 'freeze' ->> 'automatic', (r -> 'evidence' ->> 'amount')::numeric::bigint,
     r -> 'evidence' -> 'top_categories' -> 0 ->> 'category', r -> 'evidence' -> 'routes' -> 0 ->> 'from_type', r -> 'evidence' -> 'routes' -> 0 ->> 'to_type',
     r -> 'evidence' ->> 'recipients', r -> 'evidence' -> 'known_routine' ->> 'matches') FROM t.evidence('replay-owner') r),
  'true/true/2500000/club_bank_send/club_treasury/player_wallet/1000/false');
SELECT t.expect('EVIDENCE anyone but the owner is refused and told nothing',
  (t.evidence('replay-player'))::text, '{"ok": false, "refused_reason": "not_owner"}');
SELECT t.expect('EVIDENCE reading it leaves the freeze open', public.fn_ca_emergency_money_freeze_active()::text, 'true');
SELECT public.fn_ca_emergency_money_freeze_clear('replay case finished with the drain');
SELECT t.expect('EVIDENCE after a clear it shows the last freeze, closed, with its reason',
  (SELECT concat_ws('/', r ->> 'open', r -> 'freeze' ->> 'clear_reason', jsonb_array_length(r -> 'history')) FROM t.evidence('replay-owner') r),
  'false/replay case finished with the drain/1');

-- The freeze of 2026-12-23 itself: it opened under the rule of that day.
DELETE FROM smarter_private.ca_money_tripwire_excluded_categories WHERE category = 'horse_funding';
DELETE FROM smarter_private.ca_money_tripwire_freeze_trips;
SELECT public.fn_ca_money_tripwire(t.h(6) + interval '46 minutes', false);
INSERT INTO smarter_private.ca_money_tripwire_excluded_categories (category, reason)
VALUES ('horse_funding', 'Club-bank top-ups to horse wallets, registered again after the fact');
SELECT t.expect('EVIDENCE a freeze over a registered routine says so',
  (SELECT concat_ws('/', r ->> 'open', r -> 'evidence' -> 'known_routine' ->> 'matches', r -> 'evidence' -> 'known_routine' ->> 'share_percent',
     r -> 'evidence' -> 'known_routine' -> 'categories' ->> 0, r -> 'evidence' ->> 'recipients') FROM t.evidence('replay-owner') r),
  'true/true/100.0/horse_funding/660');

-- 20261225162755: a drain to people under the Horse top-up label.
SELECT public.fn_ca_emergency_money_freeze_clear('replay case finished with the routine');
DELETE FROM smarter_private.ca_money_tripwire_freeze_trips;
SELECT t.batch(t.h(3) + interval '10 minutes', 'mislabel', 'horse_funding', 1000, 2500);
UPDATE public.profiles SET is_horse = false WHERE id IN
  (SELECT to_entity_id FROM public.chip_ledger WHERE club_id = t.u('mislabel'));
SELECT public.fn_ca_money_tripwire(t.h(4), false);
SELECT public.fn_ca_money_tripwire(t.h(3) + interval '20 minutes', false);
SELECT t.expect('EVIDENCE a drain labelled as a Horse top-up is never called a known routine',
  (SELECT concat_ws('/', r ->> 'open', (r -> 'evidence' ->> 'amount')::numeric::bigint, r -> 'evidence' -> 'known_routine' ->> 'matches',
     r -> 'evidence' -> 'known_routine' ->> 'share_percent') FROM t.evidence('replay-owner') r), 'true/2500000/false/0.0');
