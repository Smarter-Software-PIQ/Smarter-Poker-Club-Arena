#!/usr/bin/env python3
"""A rathole floor belongs to one cash game, proved on real isolated PostgreSQL.

Dan, 2026-11-18: a stack won in one cash game (PLO5 1/2 Classic, the game
named "PLO5 1/2 Madness") may never be carried into another cash game at the
same variant and stakes (PLO5 1/2 Lightning Games). "CLASSIC AND LIGHTNING
ARE TREATED AS SPERATE GAMES EVEN IF THEY ARE THE SAME GAME AND STAKES."

Loads the exact migration production runs
(20261118071741_rathole_floor_is_per_game_not_per_stakes.sql) onto a minimal
schema and executes the cash-out writer and every reader. No production
connection, no production writes.
"""
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261118071741_rathole_floor_is_per_game_not_per_stakes.sql'
RETURN_EXIT_MIGRATION = ROOT / 'supabase/migrations/20261202003520_rejoin_floor_follows_returning_players_actual_exit_stack.sql'
VPIP_HARDEN_MIGRATION = ROOT / 'supabase/migrations/20261202060953_rejoin_floor_preserves_prior_exit_across_vpip_eviction.sql'
VPIP_ONE_HOUR_MIGRATION = ROOT / 'supabase/migrations/20261203020813_a_low_vpip_boot_bars_the_game_for_one_hour.sql'
SESSION_OPEN_CLOSE_MIGRATION = ROOT / 'supabase/migrations/20261231092341_a_cash_session_keeps_its_start_basis_inside_one_game.sql'
EFFECTIVE_BUYIN_MIGRATION = ROOT / 'supabase/migrations/20261231092435_the_buy_in_window_says_when_a_rejoin_floor_ends.sql'
pg = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
cluster = Path(tempfile.mkdtemp(prefix='rathole-per-game-'))
socket = cluster / 's'
socket.mkdir()


def run(command):
    r = subprocess.run([str(x) for x in command], capture_output=True, text=True, timeout=60)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout


psql = [pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-U', 'postgres', '-d', 'postgres']


def query(sql):
    f = cluster / 'query.sql'
    f.write_text(sql)
    return run(psql + ['-f', f])


SCHEMA = '''
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
CREATE TABLE public.cash_games(id uuid PRIMARY KEY, ruleset_snapshot jsonb);
CREATE TABLE public.tables(
  id uuid PRIMARY KEY, club_id uuid, game_variant text, small_blind numeric, big_blind numeric,
  tournament_id uuid, cluster_id uuid, seat_game_scope text, min_buy_in numeric, max_buy_in numeric);
CREATE TABLE public.cash_player_session(
  id uuid DEFAULT gen_random_uuid(), player_id uuid, club_id uuid, scope_type text, scope_id uuid,
  table_id uuid, cluster_id uuid, variant text, sb numeric, bb numeric,
  opened_at timestamptz DEFAULT clock_timestamp(), baseline numeric,
  stay_clock_ms integer DEFAULT 600000, rejoin_window_ms integer DEFAULT 7200000,
  stay_remaining_ms integer DEFAULT 600000, stay_running boolean DEFAULT false,
  stay_last_tick_at timestamptz DEFAULT clock_timestamp(), start_basis numeric,
  closed_at timestamptz, closed_reason text, final_stack numeric,
  final_stack_captured_at timestamptz, financial_capture_status text, close_table_id uuid);
CREATE UNIQUE INDEX cash_player_session_one_open
  ON public.cash_player_session (player_id, scope_type, scope_id) WHERE closed_at IS NULL;
CREATE TABLE public.cash_rejoin_constraints(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid, club_id uuid, variant text,
  sb numeric, bb numeric, required_stack numeric CHECK (required_stack > 0), left_at timestamptz,
  expires_at timestamptz, source_table_id uuid, barred_until timestamptz);
CREATE FUNCTION public.test_assert(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'assert: %', label; END IF; END $$;
'''

# Club c, PLO5 1/2 everywhere. Classic game a1 (feeder + main), Lightning game
# b1 (feeder), a standalone PLO5 1/2 table s1, and the same Classic game at
# 2/5 (a2) for contrast.
FIXTURE = '''
INSERT INTO public.tables VALUES
 ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-00000000000c','plo5',1,2,NULL,'00000000-0000-0000-0000-00000000c1a5','cluster:00000000-0000-0000-0000-00000000c1a5',100,400),
 ('00000000-0000-0000-0000-0000000000a2','00000000-0000-0000-0000-00000000000c','plo5',1,2,NULL,'00000000-0000-0000-0000-00000000c1a5','cluster:00000000-0000-0000-0000-00000000c1a5',100,400),
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-00000000000c','plo5',1,2,NULL,'00000000-0000-0000-0000-0000000011f7','cluster:00000000-0000-0000-0000-0000000011f7',100,400),
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-00000000000c','plo5',1,2,NULL,NULL,NULL,100,400),
 ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-00000000000c','plo5',1,2,NULL,NULL,'table:00000000-0000-0000-0000-0000000000e2',100,400);
-- A pre-migration row (no game_scope column yet) earned at the Classic feeder.
INSERT INTO public.cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id)
VALUES ('00000000-0000-0000-0000-000000000111','00000000-0000-0000-0000-00000000000c','plo5',1,2,999,now(),now()+interval '2 hours','00000000-0000-0000-0000-0000000000a1');
'''

CLASSIC_FEEDER = "'00000000-0000-0000-0000-0000000000a1'"
CLASSIC_MAIN = "'00000000-0000-0000-0000-0000000000a2'"
LIGHTNING = "'00000000-0000-0000-0000-0000000000b1'"
SOLO_A = "'00000000-0000-0000-0000-0000000000e1'"
SOLO_B = "'00000000-0000-0000-0000-0000000000e2'"
WOOWOO = "'00000000-0000-0000-0000-000000000222'"
OLD = "'00000000-0000-0000-0000-000000000111'"
HORSE = "'00000000-0000-0000-0000-000000000333'"

ASSERTIONS = f'''
-- The backfill scoped the pre-migration row to the game it was earned in.
SELECT test_assert((SELECT game_scope FROM cash_rejoin_constraints WHERE player_id={OLD})
  = 'cluster:00000000-0000-0000-0000-00000000c1a5', 'backfill scopes old rows to their game');
SELECT test_assert(fn_cash_rejoin_floor({OLD},{LIGHTNING}) IS NULL, 'old Classic floor does not reach Lightning');
SELECT test_assert(fn_cash_rejoin_floor({OLD},{CLASSIC_MAIN}) = 999, 'old Classic floor still holds in Classic');

-- WooWoo leaves the Classic feeder ahead with 3,762.18.
SELECT fn_cash_session_close({WOOWOO},{CLASSIC_FEEDER},3762.18,'voluntary');
SELECT test_assert((SELECT game_scope FROM cash_rejoin_constraints WHERE player_id={WOOWOO})
  = 'cluster:00000000-0000-0000-0000-00000000c1a5', 'the writer scopes the floor to the game');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{CLASSIC_FEEDER}) = 3762.18, 'rathole holds at the same table');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{CLASSIC_MAIN}) = 3762.18, 'rathole holds across the same game');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{LIGHTNING}) IS NULL, 'Classic stack never reaches Lightning, same variant and stakes');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{SOLO_A}) IS NULL, 'Classic stack never reaches a standalone table');

-- Leaving Lightning writes a Lightning floor; it never raises the Classic floor.
SELECT fn_cash_session_close({WOOWOO},{LIGHTNING},5000,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{LIGHTNING}) = 5000, 'Lightning floor holds in Lightning');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{CLASSIC_MAIN}) = 3762.18, 'Lightning floor never reaches Classic');
SELECT test_assert((SELECT count(*) FROM cash_rejoin_constraints WHERE player_id={WOOWOO}) = 2, 'one row per game');

-- Two standalone tables at the same stakes are two games.
SELECT fn_cash_session_close({WOOWOO},{SOLO_A},700,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{SOLO_A}) = 700, 'standalone floor holds at its own table');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{SOLO_B}) IS NULL, 'standalone floor never reaches another standalone table');

-- A low-VPIP bar is for that game only.
SELECT fn_cash_session_close({HORSE},{CLASSIC_FEEDER},0,'vpip_evicted');
DO $$ BEGIN
  BEGIN
    PERFORM fn_cash_rejoin_floor({HORSE},{CLASSIC_MAIN});
    RAISE EXCEPTION 'assert: VPIP bar must refuse the same game';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'VPIP_BARRED:%' THEN RAISE; END IF;
  END;
END $$;
SELECT test_assert(fn_cash_rejoin_floor({HORSE},{LIGHTNING}) IS NULL, 'VPIP bar never reaches Lightning');
SELECT test_assert(fn_cash_game_barred_seconds('00000000-0000-0000-0000-00000000c1a5',{HORSE}) > 0, 'lobby timer shows the bar in its game');
SELECT test_assert(fn_cash_game_barred_seconds('00000000-0000-0000-0000-0000000011f7',{HORSE}) IS NULL, 'lobby timer shows nothing in another game');

-- Grants: no anonymous caller reaches any of these.
SELECT test_assert(NOT has_function_privilege('anon','public.fn_cash_rejoin_floor(uuid,uuid)','EXECUTE'), 'anon cannot read floors');
SELECT test_assert(NOT has_function_privilege('authenticated','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE'), 'browsers cannot write floors');
SELECT test_assert(NOT has_function_privilege('authenticated','public.fn_cash_game_scope_of_table(uuid)','EXECUTE'), 'scope helper is not browser-reachable');
'''

# Regression BUG-604B29E7 (@BANKAI, 2026-11-17): returning with full prior stack
# and losing down (or busting) previously kept required_stack pinned at the old
# pre-loss high-water mark and extended the 2-hour lockout.
BANKAI = "'00000000-0000-0000-0000-000000000444'"
MULTI = "'00000000-0000-0000-0000-000000000555'"
VPIP_RET = "'00000000-0000-0000-0000-000000000666'"

PRE_FIX_REPRO = f'''
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({BANKAI},'table',{CLASSIC_FEEDER},clock_timestamp()-interval '30 minutes',8.55);
SELECT fn_cash_session_close({BANKAI},{CLASSIC_FEEDER},18.39,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({BANKAI},{CLASSIC_MAIN}) = 18.39, 'initial exit sets 18.39 floor');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({BANKAI},'table',{CLASSIC_MAIN},clock_timestamp()+interval '1 second',18.39);
SELECT fn_cash_session_close({BANKAI},{CLASSIC_MAIN},7.88,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({BANKAI},{CLASSIC_MAIN}) = 18.39, 'pre-fix reproduces stale 18.39 floor after losing to 7.88');
'''

POST_FIX_ASSERTIONS = f'''
-- Reset Bankai and replay with 20261202003520 installed: returning with 18.39
-- and losing to 7.88 updates the floor to 7.88, and busting clears it.
DELETE FROM cash_rejoin_constraints WHERE player_id = {BANKAI};
DELETE FROM cash_player_session WHERE player_id = {BANKAI};
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({BANKAI},'table',{CLASSIC_FEEDER},clock_timestamp()-interval '30 minutes',8.55);
SELECT fn_cash_session_close({BANKAI},{CLASSIC_FEEDER},18.39,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({BANKAI},{CLASSIC_MAIN}) = 18.39, 'post-fix initial exit sets 18.39 floor');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({BANKAI},'table',{CLASSIC_MAIN},clock_timestamp()+interval '1 second',18.39);
SELECT fn_cash_session_close({BANKAI},{CLASSIC_MAIN},7.88,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({BANKAI},{CLASSIC_MAIN}) = 7.88, 'post-fix losing exit lowers floor to actual exit stack 7.88');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({BANKAI},'table',{CLASSIC_FEEDER},clock_timestamp()+interval '2 seconds',7.88);
SELECT fn_cash_session_close({BANKAI},{CLASSIC_FEEDER},0,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({BANKAI},{CLASSIC_MAIN}) IS NULL, 'post-fix returning and busting clears the satisfied floor');

-- Concurrent multi-table seat opened BEFORE the prior cashout still keeps GREATEST.
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({MULTI},'table',{CLASSIC_FEEDER},clock_timestamp()-interval '20 minutes',10.00),
       ({MULTI},'table',{CLASSIC_MAIN},clock_timestamp()-interval '15 minutes',10.00);
SELECT fn_cash_session_close({MULTI},{CLASSIC_FEEDER},25.00,'voluntary');
SELECT fn_cash_session_close({MULTI},{CLASSIC_MAIN},5.00,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({MULTI},{CLASSIC_FEEDER}) = 25.00, 'concurrent second seat cannot erase larger seat floor');

-- Returning with full stack and getting VPIP-evicted at 0 preserves the VPIP bar.
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_RET},'table',{CLASSIC_FEEDER},clock_timestamp()-interval '20 minutes',10.00);
SELECT fn_cash_session_close({VPIP_RET},{CLASSIC_FEEDER},15.00,'voluntary');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_RET},'table',{CLASSIC_MAIN},clock_timestamp()+interval '1 second',15.00);
SELECT fn_cash_session_close({VPIP_RET},{CLASSIC_MAIN},0,'vpip_evicted');
DO $$ BEGIN
  BEGIN
    PERFORM fn_cash_rejoin_floor({VPIP_RET},{CLASSIC_FEEDER});
    RAISE EXCEPTION 'assert: VPIP bar must remain active after bust eviction';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'VPIP_BARRED:%' THEN RAISE; END IF;
  END;
END $$;

-- Re-verify existing no-session callers still work without unassigned-record error.
SELECT fn_cash_session_close({WOOWOO},{CLASSIC_MAIN},100,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({WOOWOO},{CLASSIC_MAIN}) = 3762.18, 'no-session close retains GREATEST without record error');
SELECT test_assert(NOT has_function_privilege('authenticated','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE'), 'browsers still cannot write floors');
'''

# Hardening (from #12567, landed 2026-12-31): returning player evicted for low VPIP after losing or
# busting previously saw left_at overwritten to v_now before the returning check,
# pinning required_stack at the stale pre-loss high-water mark.
VPIP_LOSS = "'00000000-0000-0000-0000-000000000777'"
DUP_RET = "'00000000-0000-0000-0000-000000000888'"
VPIP_FIRST = "'00000000-0000-0000-0000-000000000999'"

VPIP_PRE_FIX_REPRO = f'''
INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,game_scope) VALUES
 ({VPIP_LOSS},'00000000-0000-0000-0000-00000000000c','plo5',1,2,18.39,clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '110 minutes',{CLASSIC_FEEDER},'cluster:00000000-0000-0000-0000-00000000c1a5');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_LOSS},'table',{CLASSIC_MAIN},clock_timestamp()-interval '5 minutes',18.39);
SELECT fn_cash_session_close({VPIP_LOSS},{CLASSIC_MAIN},7.88,'vpip_evicted');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={VPIP_LOSS}) = 18.39, 'pre-060953 reproduces stale 18.39 floor after vpip_evicted loss');

DELETE FROM cash_rejoin_constraints WHERE player_id = {VPIP_RET};
DELETE FROM cash_player_session WHERE player_id = {VPIP_RET};
INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,game_scope) VALUES
 ({VPIP_RET},'00000000-0000-0000-0000-00000000000c','plo5',1,2,15.00,clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '110 minutes',{CLASSIC_FEEDER},'cluster:00000000-0000-0000-0000-00000000c1a5');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_RET},'table',{CLASSIC_MAIN},clock_timestamp()-interval '5 minutes',15.00);
SELECT fn_cash_session_close({VPIP_RET},{CLASSIC_MAIN},0,'vpip_evicted');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={VPIP_RET}) = 15.00, 'pre-060953 reproduces stale 15.00 floor after vpip_evicted bust');
'''

VPIP_POST_FIX_ASSERTIONS = f'''
-- Replay returning player vpip_evicted loss with 20261202060953 installed:
-- required_stack drops to 7.88 while barred_until stays active.
DELETE FROM cash_rejoin_constraints WHERE player_id IN ({VPIP_LOSS}, {VPIP_RET});
DELETE FROM cash_player_session WHERE player_id IN ({VPIP_LOSS}, {VPIP_RET});

INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,game_scope) VALUES
 ({VPIP_LOSS},'00000000-0000-0000-0000-00000000000c','plo5',1,2,18.39,clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '110 minutes',{CLASSIC_FEEDER},'cluster:00000000-0000-0000-0000-00000000c1a5');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_LOSS},'table',{CLASSIC_MAIN},clock_timestamp()-interval '5 minutes',18.39);
SELECT fn_cash_session_close({VPIP_LOSS},{CLASSIC_MAIN},7.88,'vpip_evicted');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={VPIP_LOSS}) = 7.88, 'post-060953 vpip_evicted losing exit lowers floor to 7.88');
SELECT test_assert((SELECT barred_until > clock_timestamp() FROM cash_rejoin_constraints WHERE player_id={VPIP_LOSS}), 'post-060953 vpip_evicted losing exit keeps bar active');

-- Returning player vpip_evicted bust drops required_stack to 0.01 and keeps bar active.
INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,game_scope) VALUES
 ({VPIP_RET},'00000000-0000-0000-0000-00000000000c','plo5',1,2,15.00,clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '110 minutes',{CLASSIC_FEEDER},'cluster:00000000-0000-0000-0000-00000000c1a5');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_RET},'table',{CLASSIC_MAIN},clock_timestamp()-interval '5 minutes',15.00);
SELECT fn_cash_session_close({VPIP_RET},{CLASSIC_MAIN},0,'vpip_evicted');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={VPIP_RET}) = 0.01, 'post-060953 vpip_evicted bust resets floor to 0.01');
DO $$ BEGIN
  BEGIN
    PERFORM fn_cash_rejoin_floor({VPIP_RET},{CLASSIC_FEEDER});
    RAISE EXCEPTION 'assert: VPIP bar must stay active after bust eviction';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'VPIP_BARRED:%' THEN RAISE; END IF;
  END;
END $$;

-- First-time vpip_evicted with positive stack sets both bar and actual stack floor.
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({VPIP_FIRST},'table',{CLASSIC_FEEDER},clock_timestamp()-interval '10 minutes',10.00);
SELECT fn_cash_session_close({VPIP_FIRST},{CLASSIC_FEEDER},12.50,'vpip_evicted');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={VPIP_FIRST}) = 12.50, 'first-time vpip_evicted sets actual exit stack 12.50');
SELECT test_assert((SELECT barred_until > clock_timestamp() FROM cash_rejoin_constraints WHERE player_id={VPIP_FIRST}), 'first-time vpip_evicted sets bar');

-- Duplicate unexpired rows in the same game_scope cannot leak a stale max floor.
INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,game_scope) VALUES
 ({DUP_RET},'00000000-0000-0000-0000-00000000000c','plo5',1,2,18.39,clock_timestamp()-interval '20 minutes',clock_timestamp()+interval '1 hour',{CLASSIC_FEEDER},'cluster:00000000-0000-0000-0000-00000000c1a5'),
 ({DUP_RET},'00000000-0000-0000-0000-00000000000c','plo5',1,2,16.00,clock_timestamp()-interval '10 minutes',clock_timestamp()+interval '90 minutes',{CLASSIC_MAIN},'cluster:00000000-0000-0000-0000-00000000c1a5');
INSERT INTO cash_player_session(player_id,scope_type,scope_id,opened_at,baseline)
VALUES ({DUP_RET},'table',{CLASSIC_MAIN},clock_timestamp()-interval '5 minutes',18.39);
SELECT fn_cash_session_close({DUP_RET},{CLASSIC_MAIN},7.88,'voluntary');
SELECT test_assert(fn_cash_rejoin_floor({DUP_RET},{CLASSIC_FEEDER}) = 7.88, 'duplicate unexpired rows retire cleanly when satisfied');
'''

# Dan, 2026-12-02: "CURRENTLY YOU HAVE TO SIT OUT 2 HOURS BEFORE COMING BACK IN,
# CHANGE THAT TO 1 HOUR." The low-VPIP bar is one hour; the no-rathole window
# stays two hours; bars already running are moved to boot + 1 hour.
BAR_RUN = "'00000000-0000-0000-0000-000000000a01'"
BAR_SERVED = "'00000000-0000-0000-0000-000000000a02'"
BAR_PAST = "'00000000-0000-0000-0000-000000000a03'"
BAR_NEW = "'00000000-0000-0000-0000-000000000a04'"
BAR_BUST = "'00000000-0000-0000-0000-000000000a05'"
BAR_LEAVE = "'00000000-0000-0000-0000-000000000a06'"

VPIP_TWO_HOUR_REPRO = f'''
-- Before the one-hour migration a boot bars the game for two hours.
SELECT fn_cash_session_close({BAR_RUN},{SOLO_B},40,'vpip_evicted');
SELECT test_assert((SELECT barred_until - left_at = interval '2 hours' FROM cash_rejoin_constraints WHERE player_id={BAR_RUN}), 'pre-one-hour: a boot bars for two hours');
-- Booted 30 minutes ago: 90 minutes of bar left under the old rule.
UPDATE cash_rejoin_constraints SET left_at = left_at - interval '30 minutes', barred_until = barred_until - interval '30 minutes', expires_at = expires_at - interval '30 minutes' WHERE player_id={BAR_RUN};
-- Booted 90 minutes ago: 30 minutes of bar left under the old rule, already past one hour.
INSERT INTO cash_rejoin_constraints(player_id,club_id,variant,sb,bb,required_stack,left_at,expires_at,source_table_id,barred_until,game_scope) VALUES
 ({BAR_SERVED},'00000000-0000-0000-0000-00000000000c','plo5',1,2,55.00,clock_timestamp()-interval '90 minutes',clock_timestamp()+interval '30 minutes',{SOLO_B},clock_timestamp()+interval '30 minutes','table:' || {SOLO_B}),
-- A bar that ended yesterday is history and is not rewritten.
 ({BAR_PAST},'00000000-0000-0000-0000-00000000000c','plo5',1,2,5.00,now()-interval '26 hours',now()-interval '24 hours',{SOLO_B},now()-interval '24 hours','table:' || {SOLO_B});
'''

VPIP_ONE_HOUR_ASSERTIONS = f'''
-- Bars already running moved to boot + 1 hour; the no-rathole expiry did not move.
SELECT test_assert((SELECT barred_until - left_at = interval '1 hour' FROM cash_rejoin_constraints WHERE player_id={BAR_RUN}), 'running bar is boot + 1 hour');
SELECT test_assert((SELECT expires_at - left_at = interval '2 hours' FROM cash_rejoin_constraints WHERE player_id={BAR_RUN}), 'running bar keeps its two-hour no-rathole expiry');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={BAR_RUN}) = 40, 'running bar keeps its floor');
DO $$ BEGIN
  BEGIN
    PERFORM fn_cash_rejoin_floor({BAR_RUN},{SOLO_B});
    RAISE EXCEPTION 'assert: 30 minutes into a one-hour bar the door still refuses';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'VPIP_BARRED:%' THEN RAISE; END IF;
    IF split_part(SQLERRM, ':', 2)::integer NOT BETWEEN 1700 AND 1800 THEN
      RAISE EXCEPTION 'assert: 30 minutes of bar left, door said %', SQLERRM;
    END IF;
  END;
END $$;
-- 90 minutes served: the bar is lifted now, and the floor is still owed until two hours.
SELECT test_assert(fn_cash_rejoin_floor({BAR_SERVED},{SOLO_B}) = 55.00, 'a player who sat out an hour is let in at the stack they left with');
SELECT test_assert((SELECT barred_until <= clock_timestamp() AND expires_at > clock_timestamp() FROM cash_rejoin_constraints WHERE player_id={BAR_SERVED}), 'served bar lifted, floor still running');
SELECT test_assert((SELECT barred_until - left_at = interval '2 hours' FROM cash_rejoin_constraints WHERE player_id={BAR_PAST}), 'a bar that already ended is not rewritten');

-- A new boot with chips: one-hour bar, two-hour no-rathole floor at the exit stack.
SELECT fn_cash_session_close({BAR_NEW},{SOLO_A},25,'vpip_evicted');
SELECT test_assert((SELECT barred_until - left_at = interval '1 hour' FROM cash_rejoin_constraints WHERE player_id={BAR_NEW}), 'a new boot bars the game for exactly one hour');
SELECT test_assert((SELECT expires_at - left_at = interval '2 hours' FROM cash_rejoin_constraints WHERE player_id={BAR_NEW}), 'a new boot with chips keeps the two-hour no-rathole window');
SELECT test_assert((SELECT required_stack FROM cash_rejoin_constraints WHERE player_id={BAR_NEW}) = 25, 'a new boot with chips owes its exit stack');
DO $$ BEGIN
  BEGIN
    PERFORM fn_cash_rejoin_floor({BAR_NEW},{SOLO_A});
    RAISE EXCEPTION 'assert: a fresh boot must be refused';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE 'VPIP_BARRED:%' THEN RAISE; END IF;
    IF split_part(SQLERRM, ':', 2)::integer NOT BETWEEN 3540 AND 3600 THEN
      RAISE EXCEPTION 'assert: the door must count down from one hour, said %', SQLERRM;
    END IF;
  END;
END $$;

-- A new boot that busted: one-hour bar, nothing owed after it.
SELECT fn_cash_session_close({BAR_BUST},{SOLO_A},0,'vpip_evicted');
SELECT test_assert((SELECT barred_until - left_at = interval '1 hour' AND expires_at = barred_until AND required_stack = 0.01 FROM cash_rejoin_constraints WHERE player_id={BAR_BUST}), 'a busted boot is barred one hour and owes no floor');

-- Leaving by choice is not a bar, and the no-rathole window is still two hours.
SELECT fn_cash_session_close({BAR_LEAVE},{SOLO_A},300,'voluntary');
SELECT test_assert((SELECT barred_until IS NULL AND expires_at - left_at = interval '2 hours' AND required_stack = 300 FROM cash_rejoin_constraints WHERE player_id={BAR_LEAVE}), 'no-rathole window is still two hours');
'''

# Sibling & floor-expiry proof (from #12567, landed 2026-12-31):
# 1. Seed the exact pre-fix fn_cash_session_open and pre-fix
#    fn_cash_effective_buyin, reproduce Classic start_basis leaking into Lightning
#    at the same stakes and missing floor_expires_at.
# 2. Apply 20261231092341 and 20261231092435 (verifying exact production preimage MD5s!).
# 3. Prove per-game start_basis isolation, floor_expires_at / floor_remaining_seconds,
#    and advisory-serialized fn_cash_session_close.
SIBLING_PLAYER = "'00000000-0000-0000-0000-000000000aaa'"

PRE_SIBLING_STUBS = f'''
CREATE OR REPLACE FUNCTION public.fn_cash_session_open(p_user_id uuid, p_table_id uuid, p_buy_in numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_id uuid; v_stay integer := 600000; v_rejoin integer := 7200000; v_snap jsonb;
  v_prev record; v_basis numeric;
BEGIN
  SELECT t.id, t.club_id, t.game_variant, t.small_blind, t.big_blind, t.tournament_id, t.cluster_id,
         t.max_buy_in
    INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN NULL; END IF;

  -- A game's snapshot may RAISE the two clocks (never lower: CHECK floors on
  -- the session row and the create function both refuse it).
  IF v_t.cluster_id IS NOT NULL THEN
    SELECT g.ruleset_snapshot INTO v_snap FROM public.cash_games g WHERE g.id = v_t.cluster_id;
    IF v_snap IS NOT NULL THEN
      v_stay   := GREATEST(600000,  coalesce((v_snap->>'stay_clock_min')::integer, 10) * 60000);
      v_rejoin := GREATEST(7200000, coalesce((v_snap->>'rejoin_window_min')::integer, 120) * 60000);
    END IF;
  END IF;

  IF p_buy_in IS NOT NULL THEN
    UPDATE public.cash_player_session
       SET closed_at = clock_timestamp(), closed_reason = 'stale_on_reopen'
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;

  -- START BASIS (20261111174148): the opening buy-in, never above the table
  -- maximum. A re-entry inside the rejoin window (the rathole rule brings the
  -- whole stack back) keeps the basis of the session it re-enters from. Only
  -- the basis is carried: an obligation lives on the session row, which a
  -- seat move keeps, and a session that closed (a bust, a closure, a forced
  -- removal, an honoured departure) closed with it.
  SELECT s.* INTO v_prev FROM public.cash_player_session s
   WHERE s.player_id = p_user_id AND s.club_id IS NOT DISTINCT FROM v_t.club_id
     AND s.variant IS NOT DISTINCT FROM v_t.game_variant
     AND s.sb IS NOT DISTINCT FROM v_t.small_blind AND s.bb IS NOT DISTINCT FROM v_t.big_blind
     AND s.closed_at IS NOT NULL
     AND s.closed_at > clock_timestamp() - make_interval(secs => coalesce(s.rejoin_window_ms, 7200000) / 1000.0)
   ORDER BY s.closed_at DESC LIMIT 1;
  v_basis := GREATEST(COALESCE(p_buy_in, 0), 0);
  IF coalesce(v_t.max_buy_in, 0) > 0 THEN v_basis := least(v_basis, v_t.max_buy_in); END IF;
  IF v_prev.id IS NOT NULL AND v_prev.start_basis IS NOT NULL THEN v_basis := v_prev.start_basis; END IF;

  INSERT INTO public.cash_player_session
    (player_id, club_id, scope_type, scope_id, table_id, cluster_id, variant, sb, bb, baseline,
     stay_clock_ms, rejoin_window_ms, stay_remaining_ms, stay_running, stay_last_tick_at, opened_at,
     start_basis)
  VALUES
    (p_user_id, v_t.club_id, 'table', p_table_id, p_table_id, v_t.cluster_id, v_t.game_variant,
     v_t.small_blind, v_t.big_blind, GREATEST(COALESCE(p_buy_in, 0), 0),
     v_stay, v_rejoin, v_stay, false, clock_timestamp(), clock_timestamp(),
     v_basis)
  ON CONFLICT (player_id, scope_type, scope_id) WHERE closed_at IS NULL DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.cash_player_session
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_effective_buyin(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_min numeric; v_max numeric; v_bb numeric; v_floor numeric; v_eff numeric;
  v_barred_secs integer;
BEGIN
  SELECT t.min_buy_in, t.max_buy_in, t.big_blind INTO v_min, v_max, v_bb
    FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;
  IF COALESCE(v_min, 0) <= 0 THEN v_min := COALESCE(v_bb, 0) * 40; END IF;
  IF COALESCE(v_max, 0) <= 0 THEN v_max := COALESCE(v_bb, 0) * 200; END IF;
  v_eff := v_min;
  IF v_uid IS NOT NULL THEN
    BEGIN
      v_floor := public.fn_cash_rejoin_floor(v_uid, p_table_id);
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM LIKE 'VPIP_BARRED:%' THEN
        v_barred_secs := nullif(regexp_replace(SQLERRM, '^VPIP_BARRED:', ''), '')::integer;
      ELSE
        RAISE;
      END IF;
    END;
    IF v_floor IS NOT NULL THEN
      v_eff := GREATEST(v_min, v_floor);
      v_max := GREATEST(v_max, v_eff);
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'min', v_eff, 'max', v_max,
                            'table_min', v_min, 'floor_applied', v_floor IS NOT NULL AND v_eff > v_min,
                            'barred_seconds', v_barred_secs);
END;
$function$;

-- Pre-fix repro: Classic start_basis=300 leaks into Lightning at same stakes,
-- and fn_cash_effective_buyin omits floor_expires_at.
SELECT fn_cash_session_open({SIBLING_PLAYER},{CLASSIC_FEEDER},300);
SELECT fn_cash_session_close({SIBLING_PLAYER},{CLASSIC_FEEDER},350,'voluntary');
SELECT fn_cash_session_open({SIBLING_PLAYER},{LIGHTNING},120);
SELECT test_assert(
  (SELECT start_basis FROM cash_player_session WHERE player_id={SIBLING_PLAYER} AND scope_id={LIGHTNING} AND closed_at IS NULL) = 300,
  'before the fix: reproduces Classic start_basis leaking into Lightning at same stakes'
);
SELECT set_config('request.jwt.claim.sub', {SIBLING_PLAYER}, false);
SELECT test_assert(
  NOT (fn_cash_effective_buyin({CLASSIC_MAIN}) ? 'floor_expires_at'),
  'before the fix: fn_cash_effective_buyin omits floor_expires_at'
);
'''

POST_SIBLING_ASSERTIONS = f'''
DELETE FROM cash_player_session WHERE player_id = {SIBLING_PLAYER};
DELETE FROM cash_rejoin_constraints WHERE player_id = {SIBLING_PLAYER};

-- Classic 300 -> close at 350 -> open Lightning at 120: start_basis stays 120 (isolated per game).
SELECT fn_cash_session_open({SIBLING_PLAYER},{CLASSIC_FEEDER},300);
SELECT fn_cash_session_close({SIBLING_PLAYER},{CLASSIC_FEEDER},350,'voluntary');
SELECT fn_cash_session_open({SIBLING_PLAYER},{LIGHTNING},120);
SELECT test_assert(
  (SELECT start_basis FROM cash_player_session WHERE player_id={SIBLING_PLAYER} AND scope_id={LIGHTNING} AND closed_at IS NULL) = 120,
  'after the fix: Classic start_basis does not leak into Lightning at same stakes'
);
-- Rejoining the same Classic game (main table in same cluster) preserves start_basis=300.
SELECT fn_cash_session_open({SIBLING_PLAYER},{CLASSIC_MAIN},350);
SELECT test_assert(
  (SELECT start_basis FROM cash_player_session WHERE player_id={SIBLING_PLAYER} AND scope_id={CLASSIC_MAIN} AND closed_at IS NULL) = 300,
  'after the fix: rejoining same Classic game preserves start_basis=300'
);

-- fn_cash_effective_buyin returns floor_expires_at and positive floor_remaining_seconds on Classic,
-- and null floor_expires_at on Lightning (no floor applied).
SELECT set_config('request.jwt.claim.sub', {SIBLING_PLAYER}, false);
SELECT test_assert(
  (fn_cash_effective_buyin({CLASSIC_MAIN})->>'floor_applied')::boolean = true
  AND (fn_cash_effective_buyin({CLASSIC_MAIN})->>'floor_expires_at') IS NOT NULL
  AND (fn_cash_effective_buyin({CLASSIC_MAIN})->>'floor_remaining_seconds')::integer > 7000,
  'after the fix: fn_cash_effective_buyin returns floor_expires_at and remaining seconds when floored'
);
SELECT test_assert(
  (fn_cash_effective_buyin({LIGHTNING})->>'floor_applied')::boolean = false
  AND (fn_cash_effective_buyin({LIGHTNING})->>'floor_expires_at') IS NULL
  AND (fn_cash_effective_buyin({LIGHTNING})->>'floor_remaining_seconds') IS NULL,
  'after the fix: fn_cash_effective_buyin returns null expiry when no floor applies'
);
-- The session close rebuild keeps the one-hour low-VPIP bar (20261203020813) and the two-hour no-rathole window.
SELECT test_assert(
  position('v_bar_window constant integer := 3600000' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure)) > 0
  AND position('v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure)) > 0
  AND position('v_window := 7200000;' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure)) > 0,
  'after the fix: fn_cash_session_close keeps the one-hour VPIP bar and two-hour no-rathole window'
);
'''

try:
    shared = Path(run([pg / 'pg_config', '--sharedir']).strip())
    run([pg / 'initdb', '-L', shared, '-D', cluster / 'data', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([pg / 'pg_ctl', '-D', cluster / 'data', '-l', cluster / 'server.log', '-o', f"-h '' -k {socket}", '-w', 'start'])
    query(SCHEMA)
    query(FIXTURE)
    query(MIGRATION.read_text())
    query(ASSERTIONS)
    query(PRE_FIX_REPRO)
    query(RETURN_EXIT_MIGRATION.read_text())
    query(POST_FIX_ASSERTIONS)
    query(VPIP_PRE_FIX_REPRO)
    query(VPIP_HARDEN_MIGRATION.read_text())
    query(VPIP_POST_FIX_ASSERTIONS)
    query(VPIP_TWO_HOUR_REPRO)
    query(VPIP_ONE_HOUR_MIGRATION.read_text())
    query(VPIP_ONE_HOUR_ASSERTIONS)
    query(PRE_SIBLING_STUBS)
    query(SESSION_OPEN_CLOSE_MIGRATION.read_text())
    query(EFFECTIVE_BUYIN_MIGRATION.read_text())
    query(POST_SIBLING_ASSERTIONS)
    print('rathole floor per game + returning exit stack + vpip_evicted hardening + one-hour VPIP bar + session open/expiry hardening: every assertion held on native PostgreSQL')
finally:
    subprocess.run([str(pg / 'pg_ctl'), '-D', str(cluster / 'data'), '-m', 'immediate', 'stop'], capture_output=True)
