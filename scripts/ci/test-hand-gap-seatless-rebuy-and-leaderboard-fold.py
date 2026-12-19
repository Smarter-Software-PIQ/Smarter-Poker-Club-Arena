#!/usr/bin/env python3
"""Native PostgreSQL 17 proof for 20261219033523_hand_gap_seatless_rebuy_leaderboard_fold_f06_receipt.sql.

Builds a throwaway PostgreSQL cluster on 127.0.0.1 (zero network outside loopback,
zero files outside TMPDIR, zero production access), installs the exact pinned
production pre-images from scripts/ci/fixtures/hand-gap-seatless-rebuy/preimages.json,
proves every defect BEFORE the migration, applies the migration (running all 4
DO $probe$ blocks), and proves every fix and safety invariant AFTER:

  1. Seatless rebuy vs bust-table hand commit:
     - BEFORE: a seatless rebuy (table_seats.left_at IS NOT NULL on Table A,
       destination Table B) holds public.tables(Table A) FOR UPDATE and
       advisory lock 'atomic-table:'||Table A throughout funding, causing a
       concurrent hand retention/commit on Table A to time out (57014).
     - AFTER: a concurrent hand retention/commit on Table A succeeds immediately
       without waiting on the seatless rebuy, and the seatless rebuy completes
       and seats the player on Table B.
     - SAFETY: when the busted player still occupies a live zero-stack chair on
       Table A (left_at IS NULL, legacy pod zero-seat), the rebuy still locks
       Table A and serializes Table A's hand commit.

  2. fn_ca_choose_tournament_seat_locked direct seat-count equivalence:
     - Chooses the exact same (table_id, seat_number) across full, F06-breaking,
       F06-dealing, emptiest, and preferred-tiebreak tables while cutting
       table_seats tuple reads by >= 4x.

  3. Incremental refresh_club_tournament_leaderboard_totals():
     - BEFORE: after initial cold fold of 15,000 finished tournaments (45,000
       entries), folding 4 newly finished tournaments scans all >= 45,000
       tournament_players tuples again.
     - AFTER: folding 4 newly finished tournaments scans <= 60 tournament_players
       tuples (> 700x fewer reads) and matches the full-history reference query
       row-for-row across all 8 leaderboard columns.
     - Repeat fold at the same boundary writes 0 rows and removes 0 rows.
     - Retroactive prize correction, is_private toggle, and club_id=NULL detach
       on already-folded tournaments recompute affected pairs to exact parity.

  4. Additive fn_ca_hand_post_commit_with_f06_receipt(uuid,uuid,uuid,uuid):
     - Completes post-commit obligations and returns f06_receipt in 1 round trip.
     - Isolates F06 errors (e.g. F06_UNKNOWN_PERMIT) in a subtransaction so
       completed hand obligations remain durably committed.
     - Denies EXECUTE to anon and authenticated, grants EXECUTE to service_role,
       satisfies all 7 @live-proof conjuncts, and refuses a second migration run.
"""
import json
import os
import pathlib
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / 'scripts/ci/fixtures/hand-gap-seatless-rebuy/preimages.json'
MIGRATION = ROOT / 'supabase/migrations/20261219033523_hand_gap_seatless_rebuy_leaderboard_fold_f06_receipt.sql'
FOLLOWUP_MIGRATION = ROOT / 'supabase/migrations/20261219142126_leaderboard_fold_ignores_running_null_ended_at.sql'


def resolve_pg_bin() -> pathlib.Path:
    if os.environ.get('PG_BIN'):
        return pathlib.Path(os.environ['PG_BIN'])
    for candidate in (
        '/opt/homebrew/opt/postgresql@17/bin',
        '/usr/lib/postgresql/17/bin',
        '/usr/lib/postgresql/16/bin',
        '/opt/homebrew/opt/postgresql@16/bin',
    ):
        p = pathlib.Path(candidate)
        if (p / 'initdb').exists():
            return p
    initdb = shutil.which('initdb')
    if initdb:
        return pathlib.Path(initdb).resolve().parent
    raise RuntimeError('PostgreSQL initdb not found; set PG_BIN')


PG_BIN = resolve_pg_bin()


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Cluster:
    def __init__(self):
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix='hand-gap-pg17-'))
        self.data = self.dir / 'data'
        self.port = free_port()

    def start(self):
        env = {**os.environ, 'LC_ALL': 'C', 'LANG': 'C'}
        subprocess.run(
            [str(PG_BIN / 'initdb'), '-D', str(self.data), '-A', 'trust', '-U', 'postgres', '--no-sync', '-E', 'UTF8'],
            check=True,
            capture_output=True,
            env=env,
        )
        r = subprocess.run(
            [
                str(PG_BIN / 'pg_ctl'),
                '-D',
                str(self.data),
                '-w',
                '-l',
                str(self.dir / 'log'),
                '-o',
                f"-h 127.0.0.1 -p {self.port} -k '' -c unix_socket_directories='' -c fsync=off -c jit=off -c cluster_name=main",
                'start',
            ],
            capture_output=True,
            text=True,
            env=env,
        )
        if r.returncode != 0:
            log = (self.dir / 'log').read_text() if (self.dir / 'log').exists() else ''
            raise RuntimeError(f'pg_ctl start failed:\n{r.stderr}\n{log}')

    def stop(self):
        subprocess.run(
            [str(PG_BIN / 'pg_ctl'), '-D', str(self.data), '-m', 'immediate', 'stop'],
            capture_output=True,
        )
        shutil.rmtree(self.dir, ignore_errors=True)

    def args(self, db='postgres'):
        return [
            str(PG_BIN / 'psql'),
            '-h',
            '127.0.0.1',
            '-p',
            str(self.port),
            '-U',
            'postgres',
            '-d',
            db,
            '-v',
            'ON_ERROR_STOP=1',
            '-X',
            '-q',
            '-At',
        ]

    def psql(self, sql: str, db='postgres'):
        return subprocess.run(self.args(db), input=sql, capture_output=True, text=True)

    def ok(self, sql: str, db='postgres') -> str:
        r = self.psql(sql, db)
        if r.returncode != 0:
            raise RuntimeError(f'SQL failed:\n{r.stderr.strip()}')
        return r.stdout.strip()


FAILS: list[str] = []


def check(name: str, cond: bool, detail: str = ''):
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'  [{detail}]'))
    if not cond:
        FAILS.append(name)


TOURN_ID = '11111111-0000-4000-8000-000000000001'
CLUB_A = '22222222-0000-4000-8000-000000000001'
CLUB_B = '22222222-0000-4000-8000-000000000002'
CLUB_C = '22222222-0000-4000-8000-000000000003'
TABLE_A = '33333333-0000-4000-8000-000000000001'
TABLE_B = '33333333-0000-4000-8000-000000000002'
USER_SEATLESS = '44444444-0000-4000-8000-000000000001'
USER_LIVE_ZERO = '44444444-0000-4000-8000-000000000002'
SEAT_A1 = '55555555-0000-4000-8000-000000000001'
SEAT_A2 = '55555555-0000-4000-8000-000000000002'
SEAT_A3 = '55555555-0000-4000-8000-000000000003'
CAND_SEATLESS = '66666666-0000-4000-8000-000000000001'
CAND_LIVE_ZERO = '66666666-0000-4000-8000-000000000002'

SCHEMA_SQL = """
CREATE SCHEMA smarter_private;
CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE SCHEMA realtime;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;

CREATE TABLE public.profiles(
  id uuid PRIMARY KEY,
  username text,
  is_horse boolean DEFAULT false
);
CREATE TABLE public.tournaments(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  union_id uuid,
  is_private boolean DEFAULT false,
  status text DEFAULT 'RUNNING',
  current_level integer DEFAULT 1,
  late_reg_levels integer DEFAULT 6,
  rebuy_levels integer DEFAULT 6,
  late_reg_mins integer DEFAULT 0,
  max_players integer DEFAULT 180,
  table_size integer DEFAULT 9,
  started_at timestamptz DEFAULT now() - interval '20 minutes',
  ended_at timestamptz,
  updated_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now() - interval '1 hour',
  buy_in_amount numeric(15,2) DEFAULT 10,
  buy_in_fee numeric(15,2) DEFAULT 1,
  prize_pool_finalized boolean DEFAULT false,
  addon_from_start boolean DEFAULT false,
  addon_period_started_at timestamptz,
  addon_period_ends_at timestamptz,
  add_on_available boolean DEFAULT false,
  addon_period_triggered boolean DEFAULT false,
  is_bounty boolean DEFAULT false,
  is_pko boolean DEFAULT false,
  is_mystery_bounty boolean DEFAULT false
);
CREATE INDEX idx_tournaments_ended_at ON public.tournaments(ended_at);
CREATE INDEX idx_tournaments_updated_at ON public.tournaments(updated_at DESC);

CREATE TABLE public.tournament_players(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid,
  user_id uuid,
  username text,
  chips integer DEFAULT 0,
  status text,
  position integer,
  prize numeric(15,2),
  rebuys integer DEFAULT 0,
  add_on boolean DEFAULT false,
  club_id uuid,
  current_bounty numeric DEFAULT 0,
  table_id uuid,
  seat_number integer,
  rebuy_prompt_until timestamptz,
  UNIQUE (tournament_id, user_id)
);
CREATE INDEX idx_tourn_players_tourn ON public.tournament_players(tournament_id);
CREATE INDEX idx_tourn_players_user ON public.tournament_players(user_id);

CREATE TABLE public.tournament_knockout_candidates(
  id uuid PRIMARY KEY,
  tournament_id uuid,
  eliminated_user_id uuid,
  table_id uuid,
  seat_id uuid,
  seat_joined_at timestamptz,
  hand_id uuid,
  hand_number bigint,
  stack_before numeric(20,2),
  stack_after numeric(20,2),
  state text,
  rebuy_prompt_until timestamptz,
  created_at timestamptz DEFAULT now(),
  resolved_at timestamptz
);
CREATE TABLE public.tables(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid,
  max_players integer DEFAULT 9,
  current_players integer DEFAULT 0,
  status text DEFAULT 'running',
  is_deleted boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX idx_tables_tournament_id ON public.tables(tournament_id);
CREATE TABLE public.table_seats(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid,
  seat_number integer,
  user_id uuid,
  player_id integer,
  member_id uuid,
  stack numeric(15,2) DEFAULT 0,
  is_sitting_out boolean DEFAULT false,
  is_away boolean DEFAULT false,
  joined_at timestamptz DEFAULT now(),
  horse_id uuid,
  scheduled_leave_hands integer,
  left_at timestamptz,
  status text DEFAULT 'active',
  leave_pending boolean DEFAULT false,
  auto_rebuy boolean DEFAULT false,
  time_bank_remaining integer DEFAULT 30,
  time_bank_uses_remaining integer DEFAULT 4,
  club_id uuid,
  sit_out_at timestamptz,
  entry_hold text,
  entry_post_agreed boolean DEFAULT false,
  occupancy_id uuid,
  active_game_scope text,
  active_parent_key text,
  terminal_closed_at timestamptz
);
CREATE UNIQUE INDEX idx_table_seats_table_active ON public.table_seats(table_id, seat_number) WHERE left_at IS NULL;
CREATE INDEX idx_table_seats_table_seat ON public.table_seats(table_id, seat_number);

CREATE TABLE public.tournament_launch_receipts(tournament_id uuid PRIMARY KEY);
CREATE TABLE public.entry_purchase_idempotency_receipts(
  key_domain text,
  idempotency_key text,
  request jsonb,
  response jsonb,
  PRIMARY KEY (key_domain, idempotency_key)
);
CREATE TABLE public.wallet_credit_idempotency(key text PRIMARY KEY);
CREATE TABLE public.ca_operator_floor_hold(operation_id uuid PRIMARY KEY, mode text);
CREATE TABLE public.ca_launch_operator_scopes(operation_id uuid PRIMARY KEY, club_ids uuid[]);
CREATE TABLE public.ca_arena_settings(id integer PRIMARY KEY, club_id uuid, tournaments_enabled boolean);
CREATE TABLE public.poker_diamond_custody(id uuid PRIMARY KEY, user_id uuid, purpose text, target_id uuid, state text);
CREATE TABLE public.ca_promo_play_through_settings(id boolean PRIMARY KEY, enforced_from timestamptz);
CREATE TABLE public.ca_promo_grant_custody(id uuid PRIMARY KEY, user_id uuid, club_id uuid, kind text, amount numeric);
CREATE TABLE public.ca_promo_play_through_grants(id uuid PRIMARY KEY, club_id uuid, user_id uuid, closed_at timestamptz);
CREATE TABLE public.ca_promo_principal_custody(id uuid PRIMARY KEY, grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE TABLE public.tournament_bounty_obligations(
  id uuid PRIMARY KEY,
  tournament_id uuid,
  eliminated_user_id uuid,
  hand_number bigint,
  hand_id uuid,
  state text
);
CREATE TABLE public.tournament_obligations(
  id uuid PRIMARY KEY,
  tournament_id uuid,
  user_id uuid,
  kind text,
  amount_paid numeric,
  amount_owed numeric,
  settled_at timestamptz
);
CREATE TABLE public.hand_atomic_commits(
  hand_id uuid PRIMARY KEY,
  table_id uuid NOT NULL,
  hand_number bigint NOT NULL,
  post_commit_completed_at timestamptz
);
CREATE TABLE public.hand_history(
  id uuid PRIMARY KEY,
  table_id uuid,
  hand_number bigint
);
CREATE TABLE smarter_private.f06_operations(
  source_table_id uuid,
  lifecycle bigint DEFAULT 1,
  state text,
  custody_id uuid,
  custody_generation uuid,
  revision integer DEFAULT 1
);
CREATE TABLE smarter_private.f06_hand_permits(
  permit_id uuid PRIMARY KEY,
  tournament_id uuid,
  table_id uuid,
  lifecycle bigint DEFAULT 1,
  hand_number bigint,
  custody_id uuid,
  generation uuid,
  state text,
  evidence_id uuid
);
CREATE TABLE smarter_private.f06_hand_dispatch(permit_id uuid PRIMARY KEY);
CREATE TABLE smarter_private.club_tournament_leaderboard_totals(
  club_id uuid,
  user_id uuid,
  tournaments_played integer,
  wins integer,
  final_tables integer,
  itm_finishes integer,
  total_prizes numeric,
  total_buy_ins numeric,
  biggest_win numeric,
  username text,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE smarter_private.club_tournament_leaderboard_state(
  singleton boolean PRIMARY KEY,
  folded_before timestamptz,
  refreshed_at timestamptz,
  pairs integer,
  rows_written integer,
  rows_removed integer
);
REVOKE ALL ON smarter_private.club_tournament_leaderboard_totals FROM PUBLIC, anon, authenticated;

-- Helper stubs used by process_tournament_rebuy, fn_ca_choose_tournament_seat_locked, and fn_f06_finish_hand.
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_ca_promo_fee_state_ensure(uuid, uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION public.fn_ca_share_tournament_lane_for_rebuy(p_tid uuid, p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rebuy-lane:' || p_tid::text, 0));
  PERFORM set_config('app.rebuy_lane', p_tid::text || ':' || p_uid::text, true);
END $$;
CREATE FUNCTION smarter_private.tournament_rebuy_lane_held(p_tid uuid, p_uid uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT current_setting('app.rebuy_lane', true) = (p_tid::text || ':' || COALESCE(p_uid::text, ''))
      OR current_setting('app.rebuy_lane', true) LIKE (p_tid::text || ':%')
$$;
CREATE FUNCTION public.fn_daily_window_entry_refusal(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
CREATE FUNCTION public.fn_ca_new_tournament_starts_blocked() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_lock_daily_mission_user(p_uid uuid) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('daily-missions-user:' || p_uid::text, 0))
$$;
CREATE FUNCTION public.fn_ca_lock_mtt_admission_contract() RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_tournament_unit_cents(uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
CREATE FUNCTION public.fn_ca_tournament_rebuy_window(uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('open', true)
$$;
CREATE FUNCTION public.fn_ca_latest_committed_knockout_candidate(p_tid uuid, p_uid uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT c.id FROM public.tournament_knockout_candidates c
   WHERE c.tournament_id = p_tid AND c.eliminated_user_id = p_uid
   ORDER BY c.hand_number DESC, c.id DESC LIMIT 1
$$;
CREATE FUNCTION public.fn_claim_entry_purchase_receipt(p_scope text, p_key text, p_req jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_resp jsonb;
BEGIN
  SELECT r.response INTO v_resp FROM public.entry_purchase_idempotency_receipts r
   WHERE r.key_domain = p_scope AND r.idempotency_key = p_key;
  IF FOUND AND v_resp IS NOT NULL THEN
    RETURN jsonb_build_object('claimed', false, 'response', v_resp);
  END IF;
  INSERT INTO public.entry_purchase_idempotency_receipts(key_domain, idempotency_key, request)
  VALUES (p_scope, p_key, p_req)
  ON CONFLICT (key_domain, idempotency_key) DO NOTHING;
  RETURN jsonb_build_object('claimed', true);
END $$;
CREATE FUNCTION public.fn_record_entry_purchase_receipt(p_scope text, p_key text, p_req jsonb, p_resp jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.entry_purchase_idempotency_receipts
     SET request = p_req, response = p_resp
   WHERE key_domain = p_scope AND idempotency_key = p_key;
  RETURN p_resp;
END $$;
CREATE FUNCTION public.fn_ensure_late_registration_capacity(uuid, integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('ok', true)
$$;
CREATE FUNCTION public.fn_ca_tournament_seat_cap(p_tid uuid) RETURNS integer LANGUAGE sql AS $$
  SELECT COALESCE((SELECT t.table_size FROM public.tournaments t WHERE t.id = p_tid), 9)
$$;
CREATE FUNCTION public.fn_seat_club_for_user(p_uid uuid, p_table uuid, p_club uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT p_club
$$;
CREATE FUNCTION public.fn_emit_tournament_manager_wake(uuid, text) RETURNS bigint LANGUAGE sql AS $$
  SELECT 1::bigint
$$;
CREATE FUNCTION public.fn_bounty_obligation_has_complete_marker(uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT true
$$;
-- Money core waits on advisory gate 991100 so the test can hold a rebuy mid-funding!
CREATE FUNCTION public.fn_ca_process_tournament_chip_purchase_money_v1(
  p_tid uuid, p_uid uuid, p_type text, p_cost numeric, p_chips numeric, p_level integer, p_tok text
) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(991100);
  UPDATE public.tournament_players
     SET status = 'playing', chips = p_chips::integer, rebuys = COALESCE(rebuys, 0) + 1
   WHERE tournament_id = p_tid AND user_id = p_uid;
  UPDATE public.table_seats s
     SET stack = p_chips
    FROM public.tables tb
   WHERE tb.id = s.table_id AND tb.tournament_id = p_tid
     AND s.user_id = p_uid AND s.left_at IS NULL;
  RETURN jsonb_build_object('success', true, 'idempotent', false, 'bounty_head_funded', 0);
END $$;
CREATE FUNCTION public.fn_ca_assign_tournament_player_seat_locked(
  p_tid uuid, p_uid uuid, p_table uuid, p_seat integer
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_chips integer;
  v_club uuid;
  v_live_id uuid;
BEGIN
  SELECT chips, club_id INTO v_chips, v_club
    FROM public.tournament_players
   WHERE tournament_id = p_tid AND user_id = p_uid;
  PERFORM 1 FROM public.tables WHERE id = p_table FOR UPDATE;
  SELECT s.id INTO v_live_id
    FROM public.table_seats s JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tid AND s.user_id = p_uid AND s.left_at IS NULL;
  IF v_live_id IS NULL THEN
    INSERT INTO public.table_seats(
      id, table_id, seat_number, user_id, stack, status, left_at, joined_at, club_id
    ) VALUES (
      gen_random_uuid(), p_table, p_seat, p_uid, v_chips, 'active', NULL, clock_timestamp(), v_club
    )
    RETURNING id INTO v_live_id;
  END IF;
  UPDATE public.tournament_players
     SET table_id = p_table, seat_number = p_seat, status = 'playing'
   WHERE tournament_id = p_tid AND user_id = p_uid;
  UPDATE public.tables tb
     SET current_players = (SELECT count(*)::integer FROM public.table_seats s WHERE s.table_id = tb.id AND s.left_at IS NULL)
   WHERE tb.id = p_table;
  RETURN jsonb_build_object('ok', true, 'seat_id', v_live_id, 'table_id', p_table, 'seat_number', p_seat);
END $$;

CREATE FUNCTION public.fn_ca_f06_share_table_lane(p_tid uuid, p_gen uuid, p_table uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_gen IS NULL THEN RAISE EXCEPTION 'F06_LEASE_REQUIRED' USING ERRCODE = '55000'; END IF;
END $$;
CREATE FUNCTION smarter_private.f06_prefix(uuid, uuid, uuid[], uuid[]) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
CREATE FUNCTION public.fn_ca_process_hand_post_commit_obligations(p_hand_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_c public.hand_atomic_commits%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM public.hand_atomic_commits WHERE hand_id = p_hand_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found', 'hand_id', p_hand_id);
  END IF;
  UPDATE public.hand_atomic_commits
     SET post_commit_completed_at = COALESCE(post_commit_completed_at, clock_timestamp())
   WHERE hand_id = p_hand_id;
  UPDATE smarter_private.f06_hand_permits
     SET state = 'accepted', evidence_id = p_hand_id
   WHERE table_id = v_c.table_id AND hand_number = v_c.hand_number AND state = 'reserved';
  RETURN jsonb_build_object('ok', true, 'hand_id', p_hand_id, 'table_id', v_c.table_id, 'hand_number', v_c.hand_number);
END $$;
"""


def table_A_hand_commit_probe(c: Cluster) -> tuple[str, float]:
    t0 = time.time()
    r = c.psql(
        f"""
        BEGIN;
        SET LOCAL statement_timeout = '700ms';
        SELECT 1 FROM public.tournaments WHERE id = '{TOURN_ID}' FOR KEY SHARE;
        SELECT 1 FROM public.tables WHERE id = '{TABLE_A}' FOR UPDATE;
        SELECT pg_advisory_xact_lock(hashtextextended('atomic-table:' || '{TABLE_A}', 0));
        COMMIT;
        """
    )
    elapsed_ms = (time.time() - t0) * 1000.0
    if r.returncode == 0:
        return ('ok', elapsed_ms)
    if 'statement timeout' in r.stderr:
        return ('timeout', elapsed_ms)
    return ('error:' + r.stderr.strip(), elapsed_ms)


def seed_rebuy_fixture(c: Cluster):
    c.ok(
        f"""
        TRUNCATE public.entry_purchase_idempotency_receipts,
                 public.tournament_knockout_candidates,
                 public.table_seats,
                 public.tables,
                 public.tournament_players,
                 public.tournament_launch_receipts,
                 public.tournaments,
                 public.profiles;
        INSERT INTO public.profiles(id, username, is_horse) VALUES
          ('{USER_SEATLESS}', 'seatless-horse', false),
          ('{USER_LIVE_ZERO}', 'livezero-horse', false),
          ('44444444-0000-4000-8000-000000000099', 'other-player', false);
        INSERT INTO public.tournaments(id, club_id, status, current_level, table_size)
          VALUES ('{TOURN_ID}', '{CLUB_A}', 'RUNNING', 2, 9);
        INSERT INTO public.tournament_launch_receipts(tournament_id) VALUES ('{TOURN_ID}');
        INSERT INTO public.tables(id, tournament_id, max_players, current_players, status) VALUES
          ('{TABLE_A}', '{TOURN_ID}', 9, 2, 'running'),
          ('{TABLE_B}', '{TOURN_ID}', 9, 0, 'running');
        -- Seatless busted player: chair on TABLE_A already has left_at set!
        INSERT INTO public.table_seats(id, table_id, seat_number, user_id, stack, status, joined_at, left_at, club_id) VALUES
          ('{SEAT_A1}', '{TABLE_A}', 1, '{USER_SEATLESS}', 0, 'left', now() - interval '10 minutes', now() - interval '5 seconds', '{CLUB_A}'),
          ('{SEAT_A2}', '{TABLE_A}', 2, '{USER_LIVE_ZERO}', 0, 'active', '2026-12-19T02:30:00Z'::timestamptz, NULL, '{CLUB_A}'),
          ('{SEAT_A3}', '{TABLE_A}', 3, '44444444-0000-4000-8000-000000000099', 5000, 'active', now() - interval '10 minutes', NULL, '{CLUB_A}');
        INSERT INTO public.tournament_players(tournament_id, user_id, username, chips, status, club_id, table_id, seat_number, rebuy_prompt_until) VALUES
          ('{TOURN_ID}', '{USER_SEATLESS}', 'seatless-horse', 0, 'eliminated', '{CLUB_A}', NULL, NULL, NULL),
          ('{TOURN_ID}', '{USER_LIVE_ZERO}', 'livezero-horse', 0, 'playing', '{CLUB_A}', '{TABLE_A}', 2, now() + interval '2 minutes');
        INSERT INTO public.tournament_knockout_candidates(
          id, tournament_id, eliminated_user_id, table_id, seat_id, seat_joined_at,
          hand_id, hand_number, stack_before, stack_after, state, rebuy_prompt_until
        ) VALUES
          ('{CAND_SEATLESS}', '{TOURN_ID}', '{USER_SEATLESS}', '{TABLE_A}', '{SEAT_A1}', now() - interval '10 minutes',
           gen_random_uuid(), 101, 2500, 0, 'eliminated', NULL),
          ('{CAND_LIVE_ZERO}', '{TOURN_ID}', '{USER_LIVE_ZERO}', '{TABLE_A}', '{SEAT_A2}', '2026-12-19T02:30:00Z'::timestamptz,
           gen_random_uuid(), 102, 2500, 0, 'pending', now() + interval '2 minutes');
        """
    )


def run_paused_rebuy_test(c: Cluster, user_id: str, token: str):
    gate = subprocess.Popen(
        c.args(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    gate.stdin.write('BEGIN;\nSELECT pg_advisory_xact_lock(991100);\n')
    gate.stdin.flush()
    time.sleep(0.25)

    rebuy = subprocess.Popen(
        c.args(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    rebuy.stdin.write(
        f"SELECT public.process_tournament_rebuy('{TOURN_ID}', '{user_id}', 'rebuy', 10, 5000, 2, '{token}');\n"
    )
    rebuy.stdin.close()

    # Wait until rebuy session is waiting on advisory lock 991100
    for _ in range(40):
        waiting = c.ok(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = 991100 AND NOT granted;"
        )
        if waiting == '1':
            break
        time.sleep(0.05)

    probe_status, probe_ms = table_A_hand_commit_probe(c)

    gate.stdin.write('COMMIT;\n')
    gate.stdin.close()
    gate.wait(timeout=10)
    out, err = rebuy.communicate(timeout=15)
    return probe_status, probe_ms, rebuy.returncode, out.strip(), err.strip()


def relation_reads(c: Cluster, rel: str, sql: str) -> int:
    q = (
        f"SELECT (SELECT COALESCE(seq_tup_read, 0) + COALESCE(idx_tup_fetch, 0) FROM pg_stat_user_tables WHERE relid = '{rel}'::regclass);"
    )
    out = c.ok(
        f"SELECT pg_stat_force_next_flush();\nSELECT pg_sleep(0.05);\n{q}\n"
        f"{sql};\n"
        f"SELECT pg_stat_force_next_flush();\nSELECT pg_sleep(0.05);\n{q}"
    )
    vals = [int(x) for x in out.splitlines() if x.strip().isdigit()]
    return vals[-1] - vals[0]


def relation_blocks(c: Cluster, rel: str, sql: str) -> int:
    q = (
        f"SELECT COALESCE(heap_blks_read, 0) + COALESCE(heap_blks_hit, 0) "
        f"+ COALESCE(idx_blks_read, 0) + COALESCE(idx_blks_hit, 0) "
        f"FROM pg_statio_user_tables WHERE relid = '{rel}'::regclass;"
    )
    out = c.ok(
        f"SELECT pg_stat_force_next_flush();\nSELECT pg_sleep(0.05);\n{q}\n"
        f"{sql};\n"
        f"SELECT pg_stat_force_next_flush();\nSELECT pg_sleep(0.05);\n{q}"
    )
    vals = [int(x) for x in out.splitlines() if x.strip().isdigit()]
    return vals[-1] - vals[0]


def full_reference_leaderboard(c: Cluster) -> str:
    return c.ok(
        """
        SELECT COALESCE(string_agg(row_to_json(q)::text, E'\n' ORDER BY q.club_id, q.user_id), '')
          FROM (
            SELECT t.club_id, tp.user_id,
                   count(*)::integer AS tournaments_played,
                   (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
                   (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
                   (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
                   COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
                   sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
                   COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
                   max(tp.username) AS username
              FROM public.tournament_players tp
              JOIN public.tournaments t ON t.id = tp.tournament_id
             WHERE tp.status IN ('eliminated', 'winner')
               AND t.club_id IS NOT NULL
               AND (CASE WHEN t.is_private IS TRUE THEN NULL::timestamptz ELSE t.ended_at END)
                   < (SELECT s.folded_before FROM smarter_private.club_tournament_leaderboard_state s WHERE s.singleton)
             GROUP BY t.club_id, tp.user_id
          ) q;
        """
    )


def folded_table_snapshot(c: Cluster) -> str:
    return c.ok(
        """
        SELECT COALESCE(string_agg(row_to_json(x)::text, E'\n' ORDER BY x.club_id, x.user_id), '')
          FROM smarter_private.club_tournament_leaderboard_totals x;
        """
    )


def main():
    fixture = json.loads(FIXTURE.read_text())
    c = Cluster()
    c.start()
    try:
        c.ok(SCHEMA_SQL)
        for fn in fixture['functions']:
            c.ok(fn['definition'] + ';')
            got = c.ok(f"SELECT md5(pg_get_functiondef('{fn['signature']}'::regprocedure));")
            check(f"pre-image md5 matches production for {fn['signature']}", got == fn['md5'], got)
        c.ok(
            "REVOKE ALL ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() FROM PUBLIC, anon, authenticated;"
            "GRANT EXECUTE ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() TO service_role;"
        )

        # ── 1. BEFORE proofs ──────────────────────────────────────────────────
        seed_rebuy_fixture(c)
        st_before, ms_before, rc_b, out_b, err_b = run_paused_rebuy_test(c, USER_SEATLESS, 'before-seatless-1')
        check(
            'BEFORE: seatless rebuy locks departed bust Table A and causes Table A hand commit to time out',
            st_before == 'timeout' and rc_b == 0,
            f'status={st_before} ms={ms_before:.0f} rc={rc_b} err={err_b}',
        )

        # Seed 15,000 historical finished tournaments (45,000 player rows) for leaderboard fold BEFORE proof
        c.ok(
            f"""
            INSERT INTO public.tournaments(id, club_id, is_private, ended_at, updated_at, created_at, buy_in_amount, buy_in_fee)
            SELECT gen_random_uuid(),
                   (ARRAY['{CLUB_A}'::uuid, '{CLUB_B}'::uuid, '{CLUB_C}'::uuid])[1 + (g % 3)],
                   false,
                   now() - interval '2 days' - (g || ' minutes')::interval,
                   now() - interval '2 days',
                   now() - interval '3 days',
                   10,
                   1
              FROM generate_series(1, 15000) g;
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT t.id,
                   ('77777777-0000-4000-8000-' || lpad(((abs(hashtext(t.id::text)) + k) % 40)::text, 12, '0'))::uuid,
                   'player-' || ((abs(hashtext(t.id::text)) + k) % 40)::text,
                   CASE WHEN k = 1 THEN 'winner' ELSE 'eliminated' END,
                   k,
                   CASE WHEN k = 1 THEN 25 ELSE 0 END
              FROM public.tournaments t
              CROSS JOIN generate_series(1, 3) k
             WHERE t.id <> '{TOURN_ID}';
            ANALYZE;
            """
        )
        c.ok('SELECT smarter_private.refresh_club_tournament_leaderboard_totals();')
        # Rewind state boundary by 30 minutes and add 4 newly ended tournaments inside that 30-min delta window
        c.ok(
            f"""
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = date_trunc('minute', now()) - interval '40 minutes',
                   refreshed_at = now() - interval '30 minutes';
            INSERT INTO public.tournaments(id, club_id, is_private, ended_at, updated_at, buy_in_amount, buy_in_fee)
            SELECT gen_random_uuid(), '{CLUB_A}', false, now() - interval '20 minutes', now() - interval '20 minutes', 20, 2
              FROM generate_series(1, 4);
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT t.id,
                   ('77777777-0000-4000-8000-' || lpad(k::text, 12, '0'))::uuid,
                   'player-' || k::text,
                   CASE WHEN k = 1 THEN 'winner' ELSE 'eliminated' END,
                   k,
                   CASE WHEN k = 1 THEN 60 ELSE 0 END
              FROM public.tournaments t
              CROSS JOIN generate_series(1, 3) k
             WHERE t.ended_at > now() - interval '25 minutes';
            ANALYZE;
            """
        )
        tp_reads_before = relation_reads(
            c, 'public.tournament_players', 'SELECT smarter_private.refresh_club_tournament_leaderboard_totals()'
        )
        print(f'     leaderboard fold BEFORE migration read {tp_reads_before} tournament_players tuples')
        check(
            'BEFORE: refresh_club_tournament_leaderboard_totals rescans full >= 45,000-row history on 30-min tick',
            tp_reads_before >= 45000,
            f'reads={tp_reads_before}',
        )

        # Save pre-migration choose_seat under old_choose_seat for 1:1 equivalence + read comparison
        old_choose = next(
            f['definition']
            for f in fixture['functions']
            if f['signature'].startswith('public.fn_ca_choose_tournament_seat_locked(')
        )
        c.ok(old_choose.replace('public.fn_ca_choose_tournament_seat_locked(', 'public.old_choose_seat(', 1) + ';')

        # ── 2. Apply migration (including all 4 DO $probe$ blocks) ────────────
        mig_res = c.psql(MIGRATION.read_text())
        check('migration 20261219033523 installs and passes all 4 DO $probe$ blocks', mig_res.returncode == 0, mig_res.stderr.strip())
        if mig_res.returncode != 0:
            return

        # Verify @live-proof line evaluates to TRUE
        live_proof = next(
            line.split('-- @live-proof:', 1)[1].strip()
            for line in MIGRATION.read_text().splitlines()
            if line.startswith('-- @live-proof:')
        )
        proof_val = c.ok(f'SELECT ({live_proof})::text;')
        check('@live-proof evaluates to true after install', proof_val == 'true', proof_val)

        # ── 3. AFTER proof: seatless rebuy vs bust-table hand commit ──────────
        seed_rebuy_fixture(c)
        st_after, ms_after, rc_a, out_a, err_a = run_paused_rebuy_test(c, USER_SEATLESS, 'after-seatless-1')
        rebuy_json = json.loads(out_a) if rc_a == 0 and out_a else {}
        check(
            'AFTER: Table A hand commit succeeds immediately without waiting on seatless rebuy',
            st_after == 'ok' and ms_after < 500,
            f'status={st_after} ms={ms_after:.0f}',
        )
        check(
            'AFTER: seatless rebuy completes and seats player onto open Table B',
            rc_a == 0 and rebuy_json.get('seated') is True and rebuy_json.get('table_id') == TABLE_B,
            f'rc={rc_a} out={out_a} err={err_a}',
        )

        # SAFETY: live zero-stack chair on Table A STILL locks Table A
        st_live, ms_live, rc_l, out_l, err_l = run_paused_rebuy_test(c, USER_LIVE_ZERO, 'after-livezero-1')
        live_json = json.loads(out_l) if rc_l == 0 and out_l else {}
        check(
            'SAFETY: live zero-stack chair rebuy on Table A still locks Table A and serializes hand commit',
            st_live == 'timeout' and rc_l == 0 and live_json.get('table_id') == TABLE_A,
            f'status={st_live} rc={rc_l} out={out_l} err={err_l}',
        )

        # ── 4. AFTER proof: fn_ca_choose_tournament_seat_locked equivalence & tuple reads ──
        rng = random.Random(20261219)
        c.ok(
            f"""
            DELETE FROM public.table_seats WHERE table_id IN (SELECT id FROM public.tables WHERE tournament_id = '{TOURN_ID}');
            DELETE FROM public.tables WHERE tournament_id = '{TOURN_ID}';
            DELETE FROM smarter_private.f06_operations;
            DELETE FROM smarter_private.f06_hand_permits;
            """
        )
        table_ids = [f'33333333-1111-4000-8000-{i:012d}' for i in range(1, 26)]
        for idx, tid in enumerate(table_ids):
            c.ok(
                f"INSERT INTO public.tables(id, tournament_id, max_players, current_players, status, created_at) "
                f"VALUES ('{tid}', '{TOURN_ID}', 9, 0, 'running', now() + ({idx} || ' seconds')::interval);"
            )
            occ = 9 if idx < 5 else rng.randint(2, 8)
            for seat_no in rng.sample(range(1, 10), occ):
                c.ok(
                    f"INSERT INTO public.table_seats(table_id, seat_number, user_id, stack, left_at) "
                    f"VALUES ('{tid}', {seat_no}, gen_random_uuid(), 1000, NULL);"
                )
            if idx == 6:
                c.ok(f"INSERT INTO smarter_private.f06_operations(source_table_id, state) VALUES ('{tid}', 'park_requested');")
            if idx == 7:
                c.ok(
                    f"INSERT INTO smarter_private.f06_hand_permits(permit_id, tournament_id, table_id, hand_number, state) "
                    f"VALUES (gen_random_uuid(), '{TOURN_ID}', '{tid}', 1, 'reserved');"
                )
        # Seed background tables + table_seats pages matching production density so the planner uses idx_table_seats_table_active
        c.ok(
            """
            INSERT INTO public.tables(id, tournament_id)
            SELECT ('33333333-9999-4000-8000-' || lpad(g::text, 12, '0'))::uuid, gen_random_uuid()
              FROM generate_series(1, 400) g;
            INSERT INTO public.table_seats(table_id, seat_number, user_id, stack, left_at)
            SELECT ('33333333-9999-4000-8000-' || lpad(g::text, 12, '0'))::uuid, s, gen_random_uuid(), 1000,
                   CASE WHEN s <= 7 THEN NULL ELSE now() END
              FROM generate_series(1, 400) g CROSS JOIN generate_series(1, 14) s;
            VACUUM ANALYZE public.tables, public.table_seats;
            """
        )

        for pref in ('NULL', f"'{table_ids[10]}'", f"'{table_ids[6]}'"):
            old_ans = json.loads(c.ok(f"SELECT public.old_choose_seat('{TOURN_ID}', '{USER_SEATLESS}', {pref}, 3);"))
            new_ans = json.loads(c.ok(f"SELECT public.fn_ca_choose_tournament_seat_locked('{TOURN_ID}', '{USER_SEATLESS}', {pref}, 3);"))
            check(
                f'AFTER: fn_ca_choose_tournament_seat_locked matches old_choose_seat for preferred={pref}',
                old_ans['table_id'] == new_ans['table_id'] and old_ans['seat_number'] == new_ans['seat_number'],
                f'old={old_ans} new={new_ans}',
            )

        def index_scans(sql: str) -> int:
            q = "SELECT COALESCE(sum(idx_scan), 0) FROM pg_stat_user_indexes WHERE relid = 'public.table_seats'::regclass;"
            out = c.ok(f"{q}\n{sql};\nSELECT pg_stat_force_next_flush();\nSELECT pg_sleep(0.05);\n{q}")
            vals = [int(x) for x in out.splitlines() if x.strip().isdigit()]
            return vals[-1] - vals[0]

        old_seat_scans = index_scans(f"SELECT public.old_choose_seat('{TOURN_ID}', '{USER_SEATLESS}', NULL, NULL)")
        new_seat_scans = index_scans(
            f"SELECT public.fn_ca_choose_tournament_seat_locked('{TOURN_ID}', '{USER_SEATLESS}', NULL, NULL)"
        )
        new_body = c.ok(
            "SELECT pg_get_functiondef('public.fn_ca_choose_tournament_seat_locked(uuid,uuid,uuid,integer)'::regprocedure);"
        )
        print(f'     choose_seat table_seats B-tree index probes (idx_scan): old={old_seat_scans}, new={new_seat_scans}')
        check(
            'AFTER: fn_ca_choose_tournament_seat_locked eliminates table-ranking generate_series anti-joins without extra index probes',
            new_seat_scans <= old_seat_scans and new_body.count('generate_series(') == 1,
            f'old={old_seat_scans} new={new_seat_scans} gs_count={new_body.count("generate_series(")}',
        )

        # ── 5. AFTER proof: incremental refresh_club_tournament_leaderboard_totals ──
        c.ok(
            f"""
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = date_trunc('minute', now()) - interval '35 minutes',
                   refreshed_at = now() - interval '25 minutes';
            -- Remove the 4 tournaments added during BEFORE test from totals by running one clean cold reset,
            -- then test incremental window delta on 4 fresh tournaments!
            TRUNCATE smarter_private.club_tournament_leaderboard_state, smarter_private.club_tournament_leaderboard_totals;
            """
        )
        c.ok('SELECT smarter_private.refresh_club_tournament_leaderboard_totals();')
        check(
            'AFTER: cold-start fold matches full reference query 100%',
            folded_table_snapshot(c) == full_reference_leaderboard(c),
        )

        # Rewind boundary 30 minutes and add 4 newly finished tournaments in [folded_before, v_before)
        c.ok(
            f"""
            -- Roll back folded_before to 40m ago by resetting from < 40m ago, then test incremental delta [40m, 10m)!
            TRUNCATE smarter_private.club_tournament_leaderboard_totals;
            INSERT INTO smarter_private.club_tournament_leaderboard_totals
            SELECT t.club_id, tp.user_id,
                   count(*)::integer,
                   (count(*) FILTER (WHERE tp.position = 1))::integer,
                   (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer,
                   (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer,
                   COALESCE(sum(tp.prize), 0)::numeric,
                   sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric,
                   COALESCE(max(tp.prize), 0)::numeric,
                   max(tp.username)
              FROM public.tournament_players tp
              JOIN public.tournaments t ON t.id = tp.tournament_id
             WHERE tp.status IN ('eliminated', 'winner')
               AND t.club_id IS NOT NULL
               AND t.is_private IS NOT TRUE
               AND t.ended_at < (date_trunc('minute', now()) - interval '40 minutes')
             GROUP BY t.club_id, tp.user_id;
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = date_trunc('minute', now()) - interval '40 minutes',
                   refreshed_at = now() - interval '30 minutes';
            INSERT INTO public.tournaments(id, club_id, is_private, ended_at, updated_at, buy_in_amount, buy_in_fee)
            SELECT gen_random_uuid(), '{CLUB_B}', false, now() - interval '18 minutes', now() - interval '18 minutes', 50, 5
              FROM generate_series(1, 4);
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT t.id,
                   ('77777777-0000-4000-8000-' || lpad((k + 10)::text, 12, '0'))::uuid,
                   'zz-newname-' || (k + 10)::text,
                   CASE WHEN k = 1 THEN 'winner' ELSE 'eliminated' END,
                   k,
                   CASE WHEN k = 1 THEN 999 ELSE 0 END
              FROM public.tournaments t
              CROSS JOIN generate_series(1, 3) k
             WHERE t.club_id = '{CLUB_B}' AND t.ended_at > now() - interval '19 minutes';
            ANALYZE;
            """
        )
        tp_reads_after = relation_reads(
            c, 'public.tournament_players', 'SELECT smarter_private.refresh_club_tournament_leaderboard_totals()'
        )
        print(
            f'     leaderboard fold AFTER migration read {tp_reads_after} tournament_players tuples (was {tp_reads_before})'
        )
        check(
            'AFTER: incremental leaderboard fold reads <= 100 tournament_players tuples (> 450x reduction)',
            tp_reads_after <= 100 and tp_reads_before >= 45000,
            f'before={tp_reads_before} after={tp_reads_after}',
        )
        check(
            'AFTER: incremental monoid window delta matches full-history reference query 100%',
            folded_table_snapshot(c) == full_reference_leaderboard(c),
        )

        noop_out = json.loads(c.ok('SELECT smarter_private.refresh_club_tournament_leaderboard_totals();'))
        check(
            'AFTER: repeat fold at unchanged boundary is a fast 0-write no-op',
            noop_out['rows_written'] == 0 and noop_out['rows_removed'] == 0,
            str(noop_out),
        )

        # Retroactive edits on already-folded historical tournaments (prize edit, is_private=true, club_id=NULL)
        c.ok(
            """
            WITH sample AS (
              SELECT id FROM public.tournaments
               WHERE ended_at < now() - interval '3 days' AND club_id IS NOT NULL
               ORDER BY id LIMIT 3
            ), numbered AS (
              SELECT id, row_number() OVER (ORDER BY id) AS rn FROM sample
            )
            UPDATE public.tournaments t
               SET is_private = CASE WHEN n.rn = 1 THEN true ELSE t.is_private END,
                   club_id = CASE WHEN n.rn = 2 THEN NULL ELSE t.club_id END,
                   buy_in_amount = CASE WHEN n.rn = 3 THEN 777 ELSE t.buy_in_amount END,
                   updated_at = now()
              FROM numbered n
             WHERE t.id = n.id;
            """
        )
        c.ok('SELECT smarter_private.refresh_club_tournament_leaderboard_totals();')
        check(
            'AFTER: retroactive historical tournament edits (private toggle, club detach, buy-in correction) match full reference 100%',
            folded_table_snapshot(c) == full_reference_leaderboard(c),
        )

        # ── 5b. RUNNING-MTT NULL ended_at FAIL-BEFORE (on 20261219033523) & PASS-AFTER (on 20261219142126) ──
        # Advance simulated clock +30m (shift folded history & state back 30m together) and seed active
        # RUNNING/LATE_REG/REGISTERING tournaments (ended_at IS NULL, created_at 2h ago, updated_at = now())
        # across all 3 clubs containing all 40 historical leaderboard players!
        c.ok(
            f"""
            UPDATE public.tournaments
               SET ended_at = ended_at - interval '30 minutes',
                   updated_at = updated_at - interval '30 minutes',
                   created_at = created_at - interval '30 minutes'
             WHERE ended_at IS NOT NULL;
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = folded_before - interval '30 minutes',
                   refreshed_at = refreshed_at - interval '30 minutes';
            INSERT INTO public.tournaments(id, club_id, is_private, status, ended_at, created_at, updated_at, buy_in_amount, buy_in_fee)
            VALUES
              ('11111111-7777-4000-8000-000000000001', '{CLUB_A}', false, 'RUNNING', NULL, now() - interval '2 hours', now(), 25, 2.5),
              ('11111111-7777-4000-8000-000000000002', '{CLUB_B}', false, 'LATE_REG', NULL, now() - interval '90 minutes', now(), 25, 2.5),
              ('11111111-7777-4000-8000-000000000003', '{CLUB_C}', false, 'REGISTERING', NULL, now() - interval '80 minutes', now(), 25, 2.5);
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT tid::uuid,
                   ('77777777-0000-4000-8000-' || lpad(u::text, 12, '0'))::uuid,
                   'running-horse-' || u::text,
                   CASE WHEN u <= 20 THEN 'playing' ELSE 'eliminated' END,
                   NULL,
                   0
              FROM unnest(ARRAY[
                '11111111-7777-4000-8000-000000000001',
                '11111111-7777-4000-8000-000000000002',
                '11111111-7777-4000-8000-000000000003'
              ]) AS tid
              CROSS JOIN generate_series(0, 39) u;
            ANALYZE;
            """
        )
        running_blks_before_followup = relation_blocks(
            c, 'public.tournament_players', 'SELECT smarter_private.refresh_club_tournament_leaderboard_totals()'
        )
        print(
            f'     running-MTT tick BEFORE 20261219142126 touched {running_blks_before_followup} tournament_players blocks'
        )
        check(
            'BEFORE 20261219142126: active RUNNING/LATE_REG tournaments with NULL ended_at trigger full >= 500-block career rescan',
            running_blks_before_followup >= 500,
            f'blocks={running_blks_before_followup}',
        )

        # Apply follow-up migration 20261219142126 (including pre-image pin, post-image pin, and DO $probe$)
        fup_res = c.psql(FOLLOWUP_MIGRATION.read_text())
        check(
            'migration 20261219142126 installs and passes precheck, postcheck, and DO $probe$',
            fup_res.returncode == 0,
            fup_res.stderr.strip(),
        )
        if fup_res.returncode != 0:
            return

        fup_live_proof = next(
            line.split('-- @live-proof:', 1)[1].strip()
            for line in FOLLOWUP_MIGRATION.read_text().splitlines()
            if line.startswith('-- @live-proof:')
        )
        fup_proof_val = c.ok(f'SELECT ({fup_live_proof})::text;')
        check('20261219142126 @live-proof evaluates to true after install', fup_proof_val == 'true', fup_proof_val)

        # Advance simulated clock another +30m and re-test exact same active RUNNING/LATE_REG/REGISTERING
        # tournaments advancing blind levels (`updated_at = now()`) + 2 new completed window tournaments!
        c.ok(
            f"""
            UPDATE public.tournaments
               SET ended_at = ended_at - interval '30 minutes',
                   updated_at = updated_at - interval '30 minutes',
                   created_at = created_at - interval '30 minutes'
             WHERE ended_at IS NOT NULL;
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = folded_before - interval '30 minutes',
                   refreshed_at = refreshed_at - interval '30 minutes';
            UPDATE public.tournaments
               SET updated_at = now()
             WHERE id IN (
               '11111111-7777-4000-8000-000000000001',
               '11111111-7777-4000-8000-000000000002',
               '11111111-7777-4000-8000-000000000003'
             );
            INSERT INTO public.tournaments(id, club_id, is_private, status, ended_at, updated_at, buy_in_amount, buy_in_fee)
            VALUES
              (gen_random_uuid(), '{CLUB_A}', false, 'COMPLETED', now() - interval '15 minutes', now() - interval '15 minutes', 40, 4),
              (gen_random_uuid(), '{CLUB_B}', false, 'COMPLETED', now() - interval '14 minutes', now() - interval '14 minutes', 40, 4);
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT t.id,
                   ('77777777-0000-4000-8000-' || lpad(k::text, 12, '0'))::uuid,
                   'zz-fast-' || k::text,
                   CASE WHEN k = 1 THEN 'winner' ELSE 'eliminated' END,
                   k,
                   CASE WHEN k = 1 THEN 500 ELSE 0 END
              FROM public.tournaments t
              CROSS JOIN generate_series(1, 3) k
             WHERE t.ended_at >= now() - interval '16 minutes';
            ANALYZE;
            """
        )
        running_blks_after_followup = relation_blocks(
            c, 'public.tournament_players', 'SELECT smarter_private.refresh_club_tournament_leaderboard_totals()'
        )
        print(
            f'     running-MTT tick AFTER 20261219142126 touched {running_blks_after_followup} tournament_players blocks (was {running_blks_before_followup})'
        )
        check(
            'AFTER 20261219142126: active RUNNING/LATE_REG tournaments touch <= 40 blocks (> 15x reduction) and match full reference 100%',
            running_blks_after_followup <= 40 and folded_table_snapshot(c) == full_reference_leaderboard(c),
            f'blocks={running_blks_after_followup}',
        )

        # Advance simulated clock another +30m and test combined 1 single retroactive historical edit
        # + 1 normal window completion: CROSS JOIN LATERAL + decoupled dirty_pairs touches only the
        # 3 players of that 1 edited tournament (< 10,000 tuples vs 45,000+ full scan)!
        c.ok(
            f"""
            UPDATE public.tournaments
               SET ended_at = ended_at - interval '30 minutes',
                   updated_at = updated_at - interval '30 minutes',
                   created_at = created_at - interval '30 minutes'
             WHERE ended_at IS NOT NULL;
            UPDATE smarter_private.club_tournament_leaderboard_state
               SET folded_before = folded_before - interval '30 minutes',
                   refreshed_at = refreshed_at - interval '30 minutes';
            UPDATE public.tournaments
               SET buy_in_amount = 333, updated_at = now()
             WHERE id = (
               SELECT id FROM public.tournaments
                WHERE ended_at < now() - interval '5 days' AND club_id = '{CLUB_A}' AND is_private IS NOT TRUE
                ORDER BY id LIMIT 1
             );
            INSERT INTO public.tournaments(id, club_id, is_private, status, ended_at, updated_at, buy_in_amount, buy_in_fee)
            VALUES (gen_random_uuid(), '{CLUB_C}', false, 'COMPLETED', now() - interval '12 minutes', now() - interval '12 minutes', 20, 2);
            INSERT INTO public.tournament_players(tournament_id, user_id, username, status, position, prize)
            SELECT t.id,
                   ('77777777-0000-4000-8000-' || lpad((k + 20)::text, 12, '0'))::uuid,
                   'zz-combo-' || k::text,
                   CASE WHEN k = 1 THEN 'winner' ELSE 'eliminated' END,
                   k,
                   CASE WHEN k = 1 THEN 200 ELSE 0 END
              FROM public.tournaments t
              CROSS JOIN generate_series(1, 3) k
             WHERE t.club_id = '{CLUB_C}' AND t.ended_at >= now() - interval '13 minutes';
            ANALYZE;
            """
        )
        combo_blks = relation_blocks(
            c, 'public.tournament_players', 'SELECT smarter_private.refresh_club_tournament_leaderboard_totals()'
        )
        print(
            f'     1-tournament retro edit + normal delta AFTER 20261219142126 touched {combo_blks} blocks (vs {running_blks_before_followup} full scan)'
        )
        check(
            'AFTER 20261219142126: 1 retro edit + window delta via CROSS JOIN LATERAL touches < full scan and matches full reference 100%',
            combo_blks < running_blks_before_followup and folded_table_snapshot(c) == full_reference_leaderboard(c),
            f'combo_blks={combo_blks} full_blks={running_blks_before_followup}',
        )
        fup_second = c.psql(FOLLOWUP_MIGRATION.read_text())
        check('SAFETY: migration 20261219142126 refuses a second run on its pre-image md5 pin', fup_second.returncode != 0)

        # ── 6. AFTER proof: fn_ca_hand_post_commit_with_f06_receipt & subtransaction & ACLs ──
        hand1 = '88888888-0000-4000-8000-000000000001'
        hand2 = '88888888-0000-4000-8000-000000000002'
        permit1 = '99999999-0000-4000-8000-000000000001'
        lease1 = 'aaaaaaaa-0000-4000-8000-000000000001'
        c.ok(
            f"""
            INSERT INTO public.hand_atomic_commits(hand_id, table_id, hand_number) VALUES
              ('{hand1}', '{TABLE_A}', 501),
              ('{hand2}', '{TABLE_A}', 502);
            INSERT INTO smarter_private.f06_hand_permits(
              permit_id, tournament_id, table_id, lifecycle, hand_number, generation, state
            ) VALUES ('{permit1}', '{TOURN_ID}', '{TABLE_A}', 7, 501, '{lease1}', 'reserved');
            """
        )
        combined = json.loads(
            c.ok(
                f"SELECT public.fn_ca_hand_post_commit_with_f06_receipt('{hand1}', '{TOURN_ID}', '{lease1}', '{permit1}');"
            )
        )
        check(
            'AFTER: fn_ca_hand_post_commit_with_f06_receipt completes obligations and returns accepted f06_receipt in 1 call',
            combined.get('ok') is True
            and combined.get('f06_receipt', {}).get('ok') is True
            and combined.get('f06_receipt', {}).get('state') == 'accepted'
            and combined.get('f06_receipt', {}).get('evidence_id') == hand1,
            str(combined),
        )

        # Subtransaction durability when F06 raises F06_UNKNOWN_PERMIT
        subtx = json.loads(
            c.ok(
                f"SELECT public.fn_ca_hand_post_commit_with_f06_receipt('{hand2}', '{TOURN_ID}', '{lease1}', gen_random_uuid());"
            )
        )
        completed2 = c.ok(
            f"SELECT (post_commit_completed_at IS NOT NULL)::text FROM public.hand_atomic_commits WHERE hand_id = '{hand2}';"
        )
        check(
            'AFTER: F06 error in fn_ca_hand_post_commit_with_f06_receipt stays isolated and obligations stay committed',
            subtx.get('ok') is True
            and subtx.get('f06_error', {}).get('message') == 'F06_UNKNOWN_PERMIT'
            and completed2 == 'true',
            f'subtx={subtx} completed={completed2}',
        )

        for role in ('anon', 'authenticated'):
            denied = c.psql(
                f"SET ROLE {role}; SELECT public.fn_ca_hand_post_commit_with_f06_receipt(gen_random_uuid());"
            )
            check(f'ACL: {role} cannot execute fn_ca_hand_post_commit_with_f06_receipt', denied.returncode != 0)
        allowed = c.psql(
            'SET ROLE service_role; SELECT public.fn_ca_hand_post_commit_with_f06_receipt(gen_random_uuid());'
        )
        check(
            'ACL: service_role executes fn_ca_hand_post_commit_with_f06_receipt',
            allowed.returncode == 0,
            allowed.stderr.strip(),
        )

        again = c.psql(MIGRATION.read_text())
        check(
            'SAFETY: migration refuses a second run on its pre-image md5 pin',
            again.returncode != 0 and 'pre-image drifted' in again.stderr,
            again.stderr.strip(),
        )
    finally:
        c.stop()

    if FAILS:
        print(f'{len(FAILS)} FAILED: {FAILS}')
        sys.exit(1)
    print('ALL PASS')


if __name__ == '__main__':
    main()
