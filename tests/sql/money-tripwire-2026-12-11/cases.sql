-- Money tripwire cases (20261211213707). Run by run.sh as the postgres
-- session pg_cron uses, once BEFORE the migration (the function does not
-- exist, so every case that needs it fails) and once AFTER it. Each case
-- prints one line: name | got | want | ok.
\set ON_ERROR_STOP 1
SET client_min_messages = warning;
CREATE SCHEMA IF NOT EXISTS t;
CREATE TABLE IF NOT EXISTS t.results (phase text, name text, got text, want text, ok boolean);
CREATE OR REPLACE FUNCTION t.u(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5(p)::uuid $$;
CREATE OR REPLACE FUNCTION t.expect(p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $$ INSERT INTO t.results VALUES (current_setting('t.phase'), p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $$;
-- Run the tripwire at a moment; a missing function or an error is the answer.
CREATE OR REPLACE FUNCTION t.run(p_at timestamptz, p_dry boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF to_regprocedure('public.fn_ca_money_tripwire(timestamptz, boolean)') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'fn_ca_money_tripwire is not installed');
  END IF;
  RETURN public.fn_ca_money_tripwire(p_at, p_dry);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END $$;
CREATE OR REPLACE FUNCTION t.leg(p_at timestamptz, p_ft text, p_from uuid, p_tt text, p_to uuid, p_amt numeric, p_cat text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.chip_ledger (from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at)
  VALUES (p_ft, p_from, p_tt, p_to, p_amt, p_cat, t.u('c1'), p_at) $$;
CREATE OR REPLACE FUNCTION t.n(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN EXECUTE p_sql INTO v; RETURN v; EXCEPTION WHEN OTHERS THEN RETURN 'error: ' || SQLERRM; END $$;
CREATE OR REPLACE FUNCTION t.incidents(p_signal text) RETURNS text LANGUAGE sql AS
  $$ SELECT t.n(format('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE signal = %L', p_signal)) $$;
CREATE OR REPLACE FUNCTION t.alerts(p_alert text) RETURNS text LANGUAGE sql AS
  $$ SELECT count(*)::text FROM public.operational_alert_events WHERE source = 'money-tripwire' AND alertname = p_alert $$;
CREATE OR REPLACE FUNCTION t.freezes() RETURNS text LANGUAGE sql AS
  $$ SELECT t.n('SELECT count(*)::text FROM public.ca_emergency_money_freeze') $$;
CREATE OR REPLACE FUNCTION t.frozen() RETURNS text LANGUAGE sql AS
  $$ SELECT t.n('SELECT public.fn_ca_emergency_money_freeze_active()::text') $$;
-- The signals one run at p_at would report, as a sorted list.
CREATE OR REPLACE FUNCTION t.signals(p_at timestamptz) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(r ->> 'error', (SELECT coalesce(string_agg((h ->> 'signal') || '/' || (h ->> 'tier'), ',' ORDER BY h ->> 'signal'), 'none')
                                     FROM jsonb_array_elements(r -> 'hits') h))
    FROM t.run(p_at, true) r $$;
SELECT set_config('t.phase', :'phase', false);

-- ---- 1. Normal traffic never trips -------------------------------------------
-- One dry run every hour across the last seven seeded days (168 runs): the
-- Monday rakeback, the 625,000 owner-send hour, the 16,795.80 prize, plinko.
SELECT t.expect('NORMAL 168 hourly runs over seven days of normal traffic report no signal',
  (SELECT CASE WHEN bool_or(r ? 'error') THEN min(r ->> 'error') ELSE sum(jsonb_array_length(r -> 'hits'))::text END
     FROM generate_series(timestamptz '2026-12-03 19:00:00+00', timestamptz '2026-12-10 18:00:00+00', interval '1 hour') g
     CROSS JOIN LATERAL t.run(g, true) r), '0');
SELECT t.expect('NORMAL the rakeback agent at 15:00 on Monday (358,005.30 held) is not an account signal',
  t.signals('2026-12-07 15:00:00+00'), 'none');
SELECT t.expect('NORMAL the owner-send hour (625,000 out of the house) is below the warn tier',
  t.signals('2026-12-08 10:59:00+00'), 'none');
SELECT t.expect('NORMAL a real run over normal traffic writes no incident and no alert',
  (SELECT coalesce(r ->> 'error', (r ->> 'hits') || '/' || t.incidents('account_credit') || '/' || t.alerts('MoneyTripwireAccountCredit'))
     FROM t.run('2026-12-10 18:00:00+00') r), '0/0/0');

-- ---- 2. account_credit: one player credited 30,000 by an agent -----------------
SELECT t.leg('2026-12-12 12:00:00+00', 'agent_wallet', t.u('a9'), 'player_wallet', t.u('p77'), 30000, 'agent_send');
SELECT t.expect('ACCOUNT a 30,000 agent send to one player reports account_credit only',
  t.signals('2026-12-12 12:05:00+00'), 'account_credit/alert');
SELECT t.run('2026-12-12 12:05:00+00'); SELECT t.run('2026-12-12 12:10:00+00');
SELECT t.expect('ACCOUNT two runs: one incident, one alert, still open',
  t.incidents('account_credit') || '/' || t.alerts('MoneyTripwireAccountCredit') || '/' ||
  t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE signal = ''account_credit'' AND resolved_at IS NULL'), '1/1/1');
SELECT t.expect('ACCOUNT the alert is a warning addressed to the fleet, never an owner page',
  (SELECT severity || '/' || (payload ->> 'target_task_id') || '/' || coalesce(public.fn_ca_owner_page_kind(source, alertname, severity), 'no-page')
     FROM public.operational_alert_events WHERE source = 'money-tripwire' AND alertname = 'MoneyTripwireAccountCredit'),
  'warning/01a09b86-5ba8-7290-8657-1041f13dd3ca/no-page');
SELECT t.expect('ACCOUNT the per-account signal never freezes money', t.freezes() || '/' || t.frozen(), '0/false');
SELECT t.run('2026-12-13 12:30:00+00');
SELECT t.expect('ACCOUNT the first run after the 24 hour window resolves the incident and its alert',
  t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE signal = ''account_credit'' AND resolved_at IS NOT NULL')
  || '/' || (SELECT status FROM public.operational_alert_events WHERE source = 'money-tripwire' AND alertname = 'MoneyTripwireAccountCredit'), '1/resolved');

-- ---- 3. fan_in: twelve accounts dump 50 each onto one account ------------------
SELECT t.leg(timestamptz '2026-12-14 12:00:00+00' + g * interval '2 minutes', 'player_wallet', t.u('p' || (400 + g)), 'player_wallet', t.u('p88'), 50, 'transfer')
  FROM generate_series(1, 12) g;
SELECT t.expect('FANIN twelve senders of 50 onto one player report fan_in only', t.signals('2026-12-14 12:30:00+00'), 'fan_in/alert');
SELECT t.run('2026-12-14 12:30:00+00'); SELECT t.run('2026-12-14 12:35:00+00');
SELECT t.expect('FANIN two runs: one incident, one alert, no freeze',
  t.incidents('fan_in') || '/' || t.alerts('MoneyTripwireFanIn') || '/' || t.freezes(), '1/1/0');
SELECT t.leg(timestamptz '2026-12-14 15:00:00+00' + g * interval '2 minutes', 'player_wallet', t.u('p' || (500 + g)), 'player_wallet', t.u('p89'), 50, 'transfer')
  FROM generate_series(1, 7) g;
SELECT t.expect('FANIN seven senders stay under the eight-sender threshold', t.signals('2026-12-14 15:30:00+00'), 'none');

-- ---- 4. replay: the same promo send six times in five minutes ------------------
SELECT t.leg(timestamptz '2026-12-16 12:00:00+00' + g * interval '50 seconds', 'promo_wallet', t.u('a5'), 'player_wallet', t.u('p99'), 200, 'promo_send')
  FROM generate_series(1, 6) g;
SELECT t.expect('REPLAY six identical 200 promo sends in five minutes report replay only', t.signals('2026-12-16 12:06:00+00'), 'replay/alert');
SELECT t.run('2026-12-16 12:06:00+00'); SELECT t.run('2026-12-16 12:08:00+00');
SELECT t.expect('REPLAY two runs: one incident, one alert, no freeze',
  t.incidents('replay') || '/' || t.alerts('MoneyTripwireReplay') || '/' || t.freezes(), '1/1/0');

-- ---- 5. platform_outflow, warn tier: 1,200,000 out of the house in 30 minutes --
SELECT t.leg(timestamptz '2026-12-18 12:00:00+00' + g * interval '3 seconds', 'union_wallet', t.u('u1'), 'player_wallet', t.u('p' || g), 2000, 'promo')
  FROM generate_series(1, 600) g;
SELECT t.expect('OUTFLOW 1,200,000 in 30 minutes is the warn tier, no account is over its own threshold',
  t.signals('2026-12-18 12:31:00+00'), 'platform_outflow/alert');
SELECT t.run('2026-12-18 12:31:00+00');
SELECT t.expect('OUTFLOW the warn tier raises one alert and never freezes',
  t.incidents('platform_outflow') || '/' || t.alerts('MoneyTripwirePlatformOutflow') || '/' || t.freezes() || '/' || t.frozen(), '1/1/0/false');

-- ---- 6. platform_outflow, freeze tier: 2,500,000 in 40 minutes ----------------
SELECT t.leg(timestamptz '2026-12-20 12:00:00+00' + g * interval '2 seconds', 'club_treasury', t.u('c1'), 'player_wallet', t.u('p' || g), 2500, 'club_bank_send')
  FROM generate_series(1, 1000) g;
SELECT t.expect('FREEZE 2,500,000 in 40 minutes is the freeze tier', t.signals('2026-12-20 12:40:00+00'), 'platform_outflow/freeze');
SELECT t.run('2026-12-20 12:40:00+00');
SELECT t.expect('FREEZE the run opens the emergency freeze once, as the database actor, with a machine reason',
  t.freezes() || '/' || t.frozen() || '/' ||
  t.n('SELECT opened_by_label || ''/'' || (reason LIKE ''money-tripwire automatic freeze: 2500000.00 chips left the house%'')::text FROM public.ca_emergency_money_freeze'),
  '1/true/database:postgres/true');
SELECT t.run('2026-12-20 12:45:00+00'); SELECT t.run('2026-12-20 12:50:00+00');
SELECT t.expect('FREEZE three runs while it lasts: still one freeze row, one trip, one incident, one alert for it',
  t.freezes() || '/' || t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_freeze_trips') || '/' ||
  t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE signal = ''platform_outflow'' AND tier = ''freeze''') || '/' ||
  t.alerts('MoneyTripwirePlatformOutflow'), '1/1/1/2');
-- A person finds it was a false positive and clears it; the drain signal is still in the window.
SELECT public.fn_ca_emergency_money_freeze_clear('false positive: owner confirmed the send') WHERE t.frozen() = 'true';
SELECT t.run('2026-12-20 12:55:00+00');
SELECT t.expect('FREEZE after a person clears it, the same episode never freezes again (no flap)',
  t.freezes() || '/' || t.frozen(), '1/false');
-- The window empties, the episode resolves; a NEW freeze-tier episode three hours later is inside the cooldown.
SELECT t.run('2026-12-20 14:00:00+00');
SELECT t.leg(timestamptz '2026-12-20 15:00:00+00' + g * interval '2 seconds', 'club_treasury', t.u('c1'), 'player_wallet', t.u('p' || (g + 1000)), 2500, 'club_bank_send')
  FROM generate_series(1, 1000) g;
SELECT t.run('2026-12-20 15:40:00+00');
SELECT t.expect('FREEZE a second freeze-tier episode inside the 24 hour cooldown alerts but does not freeze again',
  t.freezes() || '/' || t.frozen() || '/' ||
  t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE signal = ''platform_outflow'' AND tier = ''freeze''') || '/' ||
  t.n('SELECT freeze_note::jsonb ->> ''why'' FROM smarter_private.ca_money_tripwire_incidents WHERE signal = ''platform_outflow'' AND opened_at = ''2026-12-20 15:40:00+00'''),
  '1/false/2/an automatic freeze already tripped inside the cooldown');
-- An owner opened a freeze by hand; the next freeze-tier episode (after the cooldown) reuses it.
SELECT public.fn_ca_emergency_money_freeze_open('owner investigating a report by hand');
SELECT t.run('2026-12-20 17:00:00+00');
SELECT t.leg(timestamptz '2026-12-22 12:00:00+00' + g * interval '2 seconds', 'club_treasury', t.u('c1'), 'player_wallet', t.u('h' || (g % 200 + 1)), 2500, 'club_bank_send')
  FROM generate_series(1, 1000) g;
SELECT t.run('2026-12-22 12:40:00+00');
SELECT t.expect('FREEZE an already-open freeze is reused, never opened twice',
  t.freezes() || '/' || t.frozen() || '/' ||
  t.n('SELECT opened::text || ''/'' || (result ->> ''already_open'') FROM smarter_private.ca_money_tripwire_freeze_trips ORDER BY id DESC LIMIT 1'),
  '2/true/false/true');
SELECT public.fn_ca_emergency_money_freeze_clear('owner finished the investigation') WHERE t.frozen() = 'true';
SELECT t.run('2026-12-22 14:00:00+00');

-- ---- 7. One row switches the automatic freeze off ---------------------------
SELECT t.n('UPDATE smarter_private.ca_money_tripwire_settings SET value = 0 WHERE key = ''auto_freeze_enabled'' RETURNING key');
SELECT t.leg(timestamptz '2026-12-24 12:00:00+00' + g * interval '2 seconds', 'club_treasury', t.u('c1'), 'player_wallet', t.u('p' || (g + 500)), 2500, 'club_bank_send')
  FROM generate_series(1, 1000) g;
SELECT t.run('2026-12-24 12:40:00+00');
SELECT t.expect('SWITCH auto_freeze_enabled = 0: the freeze tier alerts and never freezes',
  t.freezes() || '/' || t.frozen() || '/' ||
  t.n('SELECT freeze_note::jsonb ->> ''why'' FROM smarter_private.ca_money_tripwire_incidents WHERE opened_at = ''2026-12-24 12:40:00+00'''),
  '2/false/auto_freeze_enabled is 0');
SELECT t.n('UPDATE smarter_private.ca_money_tripwire_settings SET value = 1 WHERE key = ''auto_freeze_enabled'' RETURNING key');

-- ---- 8. Horses and humans are the same account --------------------------------
-- The same account_credit and fan_in patterns against a Horse (h7) and a
-- person (p7), in separate windows: the same signals, figures and thresholds.
SELECT t.leg('2026-12-26 12:00:00+00', 'agent_wallet', t.u('a9'), 'player_wallet', t.u('h7'), 30000, 'agent_send');
SELECT t.leg(timestamptz '2026-12-26 12:00:00+00' + g * interval '2 minutes', 'player_wallet', t.u('p' || (600 + g)), 'player_wallet', t.u('h7'), 50, 'transfer') FROM generate_series(1, 12) g;
SELECT t.leg('2026-12-28 12:00:00+00', 'agent_wallet', t.u('a9'), 'player_wallet', t.u('p7'), 30000, 'agent_send');
SELECT t.leg(timestamptz '2026-12-28 12:00:00+00' + g * interval '2 minutes', 'player_wallet', t.u('p' || (600 + g)), 'player_wallet', t.u('p7'), 50, 'transfer') FROM generate_series(1, 12) g;
SELECT t.expect('HORSES a Horse and a person drained the same way read the same',
  (SELECT CASE WHEN h ? 'error' THEN h ->> 'error' ELSE (
     SELECT string_agg((x ->> 'signal') || ':' || (x ->> 'observed') || '>' || (x ->> 'threshold'), ',' ORDER BY x ->> 'signal') FROM jsonb_array_elements(h -> 'hits') x) END
     FROM t.run('2026-12-26 12:30:00+00', true) h)
  || ' | ' ||
  (SELECT CASE WHEN p ? 'error' THEN p ->> 'error' ELSE (
     SELECT string_agg((x ->> 'signal') || ':' || (x ->> 'observed') || '>' || (x ->> 'threshold'), ',' ORDER BY x ->> 'signal') FROM jsonb_array_elements(p -> 'hits') x) END
     FROM t.run('2026-12-28 12:30:00+00', true) p),
  'account_credit:30600.00>24158.250,fan_in:12>8 | account_credit:30600.00>24158.250,fan_in:12>8');

-- ---- 9. Settings and the dry run ---------------------------------------------
SELECT t.expect('SETTINGS every threshold is one row with its evidence', t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_settings WHERE length(evidence) >= 10'), '27');
SELECT set_config('t.runs_before', t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_runs'), false);
SELECT set_config('t.dry', (SELECT coalesce(r ->> 'error', (r ->> 'dry_run') || '/' || jsonb_array_length(r -> 'hits'))
                              FROM t.run('2026-12-26 12:30:00+00', true) r), false);
SELECT t.expect('DRYRUN a dry run that sees two signals writes no run and no incident',
  current_setting('t.dry') || '/' ||
  (t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_runs') = current_setting('t.runs_before'))::text || '/' ||
  t.n('SELECT count(*)::text FROM smarter_private.ca_money_tripwire_incidents WHERE opened_at >= ''2026-12-26'''),
  'true/2/true/0');
SELECT t.expect('ROLES no browser role can run it',
  t.n('SELECT has_function_privilege(''anon'', ''public.fn_ca_money_tripwire(timestamptz, boolean)'', ''EXECUTE'')::text || ''/'' || has_function_privilege(''authenticated'', ''public.fn_ca_money_tripwire(timestamptz, boolean)'', ''EXECUTE'')::text'),
  'false/false');
