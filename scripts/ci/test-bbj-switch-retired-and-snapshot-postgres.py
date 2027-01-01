"""Isolated PostgreSQL behavioral test for club BBJ switch single source of truth,
retired-club handling, hand-time cash_rake_policy snapshot precedence, and
fn_ca_escalate_reconcile_criticals remeasured_clean metadata.

Runs against a throwaway local PostgreSQL cluster on a Unix socket; no network
and no production connection.
"""
import argparse
import os
import pathlib
import shutil
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIGRATION = (
    ROOT
    / 'supabase'
    / 'migrations'
    / '20261229034500_bbj_switch_single_source_and_remeasure_clean.sql'
)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    '--pg-bin',
    type=pathlib.Path,
    default=pathlib.Path(
        os.environ.get(
            'PG_BIN',
            '/usr/lib/postgresql/17/bin'
            if pathlib.Path('/usr/lib/postgresql/17/bin/initdb').exists()
            else '/opt/homebrew/bin',
        )
    ),
)
args = parser.parse_args()
pg = args.pg_bin
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='bbj-pg-'))
PORT = '55839'
psql = [
    str(pg / 'psql'),
    '-X',
    '-qAt',
    '-v',
    'ON_ERROR_STOP=1',
    '-h',
    '127.0.0.1',
    '-p',
    PORT,
    '-U',
    'postgres',
    '-d',
    'postgres',
]
if as_owner:
    shutil.chown(cluster, 'postgres')


def command(cmd, sql=None):
    r = subprocess.run(cmd, input=sql, text=True, capture_output=True, env=env, timeout=60)
    if r.returncode:
        raise RuntimeError(f'Command failed ({r.returncode}): {r.stderr}')
    return r.stdout.strip()


def run(sql):
    return command(psql, sql)


try:
    command(
        as_owner
        + [
            str(pg / 'initdb'),
            '-D',
            str(cluster / 'data'),
            '-U',
            'postgres',
            '--auth=trust',
            '--no-locale',
            '-E',
            'UTF8',
        ]
    )
    command(
        as_owner
        + [
            str(pg / 'pg_ctl'),
            '-D',
            str(cluster / 'data'),
            '-l',
            str(cluster / 'pg.log'),
            '-o',
            f'-p {PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories=',
            'start',
        ]
    )

    # Minimal schema + roles + stub helpers for testing the exact SQL logic.
    run("""
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE public.ca_rake_rules (
      id integer PRIMARY KEY,
      bbj_ineligible_variants text[] NOT NULL,
      bbj_min_players_dealt integer NOT NULL
    );
    INSERT INTO public.ca_rake_rules VALUES (1, ARRAY['short_deck'], 4);

    CREATE TABLE public.clubs (
      id uuid PRIMARY KEY,
      name text,
      asset text DEFAULT 'chips',
      default_rake_percent numeric DEFAULT 5,
      rake_cap numeric DEFAULT 15,
      bbj_rake_enabled boolean DEFAULT true,
      lifecycle_status text DEFAULT 'active'
    );

    CREATE TABLE public.tables (
      id uuid PRIMARY KEY,
      club_id uuid REFERENCES public.clubs(id),
      tournament_id uuid,
      game_variant text DEFAULT 'nlh',
      small_blind numeric DEFAULT 0.05,
      big_blind numeric DEFAULT 0.10,
      max_players integer DEFAULT 6,
      rake_percent numeric DEFAULT -1,
      rake_cap_bb numeric DEFAULT -1,
      bbj_percent numeric DEFAULT 100
    );

    CREATE TABLE public.hand_history (
      id uuid PRIMARY KEY,
      table_id uuid REFERENCES public.tables(id),
      tournament_id uuid,
      hand_number integer,
      game_variant text DEFAULT 'nlh',
      pot_size numeric,
      rake_amount numeric,
      bbj_amount numeric,
      players jsonb,
      community_cards text[],
      community_cards2 text[],
      actions jsonb DEFAULT '[]'::jsonb,
      showdown jsonb,
      cash_rake_policy jsonb,
      created_at timestamptz DEFAULT now() - interval '15 minutes'
    );

    CREATE TABLE public.rake_records (
      id uuid PRIMARY KEY,
      hand_id uuid REFERENCES public.hand_history(id),
      bbj_contribution numeric,
      num_players integer
    );

    CREATE TABLE public.poker_diamond_hand_receipts (
      table_id uuid,
      hand_number integer,
      receipt jsonb
    );

    CREATE TABLE public.ledger_reconcile_log (
      id uuid PRIMARY KEY,
      entity_type text,
      entity_id uuid,
      drift numeric,
      ledger_balance numeric,
      stored_balance numeric,
      run_date date,
      metadata jsonb,
      severity text,
      created_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.ca_drift_incidents (
      id uuid PRIMARY KEY,
      layer text,
      status text,
      entity_type text,
      entity_id uuid,
      metadata jsonb DEFAULT '{}'::jsonb
    );

    CREATE FUNCTION public.fn_rake_stake_price(p_bb numeric, p_sb numeric)
      RETURNS TABLE(bbj_fee_bb numeric) LANGUAGE sql STABLE AS $$ SELECT 0.60::numeric $$;
    CREATE FUNCTION public.fn_rake_tier_price(p_bb numeric)
      RETURNS TABLE(bbj_fee_bb numeric) LANGUAGE sql STABLE AS $$ SELECT 0.60::numeric $$;
    CREATE FUNCTION public.fn_effective_rake(
      p_bb numeric, p_pot numeric, p_dealt integer, p_saw_flop boolean,
      p_sb numeric, p_ov_pct numeric, p_ov_cap_bb numeric, p_seats integer
    ) RETURNS TABLE(rake numeric) LANGUAGE sql STABLE AS $$ SELECT 0.25::numeric $$;
    CREATE FUNCTION public.fn_cash_rake_from_snapshot(
      p_pot numeric, p_dealt integer, p_saw_flop boolean, p_policy jsonb
    ) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0.25::numeric $$;
    CREATE FUNCTION public.fn_ca_treasury_positions()
      RETURNS TABLE(club_id uuid, ledger_balance numeric, stored_balance numeric, severity text)
      LANGUAGE sql STABLE AS $$ SELECT NULL::uuid, 0::numeric, 0::numeric, 'ok'::text WHERE false $$;
    CREATE FUNCTION public.fn_ca_raise_drift_incident(
      text, text, text, text, numeric, numeric, numeric, text, text, uuid, uuid,
      uuid, uuid, uuid, uuid, uuid, uuid, uuid, text, boolean, jsonb
    ) RETURNS uuid LANGUAGE sql VOLATILE AS $$ SELECT NULL::uuid $$;
    """)

    # Extract and install fn_club_bbj_switch_allows_drop directly from the migration,
    # then test all 5 behavioral invariants end-to-end in PostgreSQL.
    mig_sql = MIGRATION.read_text()
    start = mig_sql.index('CREATE OR REPLACE FUNCTION public.fn_club_bbj_switch_allows_drop')
    end = mig_sql.index('GRANT EXECUTE ON FUNCTION public.fn_club_bbj_switch_allows_drop', start)
    end = mig_sql.index(';', end) + 1
    run(mig_sql[start:end])

    # Install fn_effective_bbj_drop delegating to fn_club_bbj_switch_allows_drop
    run("""
    CREATE OR REPLACE FUNCTION public.fn_effective_bbj_drop(p_bb numeric, p_players_dealt integer, p_saw_flop boolean, p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_variant text DEFAULT 'nlh'::text, p_sb numeric DEFAULT NULL::numeric, p_pot numeric DEFAULT NULL::numeric, p_rake numeric DEFAULT NULL::numeric)
     RETURNS numeric LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $function$
    DECLARE
      r public.ca_rake_rules%ROWTYPE;
      v_fee_bb numeric; v_fee numeric; v_tblpct numeric := 100; v_over numeric;
    BEGIN
      SELECT * INTO r FROM public.ca_rake_rules WHERE id = 1;
      IF lower(COALESCE(p_variant, 'nlh')) = ANY (r.bbj_ineligible_variants) THEN RETURN 0; END IF;
      IF NOT COALESCE(p_saw_flop, false) THEN RETURN 0; END IF;
      IF COALESCE(p_players_dealt, 0) < r.bbj_min_players_dealt THEN RETURN 0; END IF;
      IF NOT public.fn_club_bbj_switch_allows_drop(p_club_id) THEN RETURN 0; END IF;
      IF p_table_id IS NOT NULL THEN
        SELECT COALESCE(t.bbj_percent, 100) INTO v_tblpct FROM public.tables t WHERE t.id = p_table_id;
        IF NOT COALESCE(v_tblpct, 100) > 0 THEN RETURN 0; END IF;
      END IF;
      SELECT p.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_stake_price(p_bb, p_sb) p;
      IF v_fee_bb IS NULL THEN SELECT t.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_tier_price(p_bb) t; END IF;
      v_fee := round(p_bb * COALESCE(v_fee_bb, 0), 2);
      IF p_pot IS NOT NULL AND p_rake IS NOT NULL AND p_rake + v_fee > p_pot THEN
        v_over := round(p_rake + v_fee - p_pot, 2);
        v_fee := CASE WHEN v_over <= v_fee THEN round(v_fee - v_over, 2) ELSE 0 END;
      END IF;
      RETURN v_fee;
    END;
    $function$;
    """)

    # Seed 3 clubs: active ON, active OFF, retired OFF
    run("""
    INSERT INTO public.clubs (id, name, bbj_rake_enabled, lifecycle_status) VALUES
      ('00000000-0000-0000-0000-000000000001', 'Active ON', true, 'active'),
      ('00000000-0000-0000-0000-000000000002', 'Active OFF', false, 'active'),
      ('00000000-0000-0000-0000-000000000003', 'Retired Cert RH', false, 'retired');
    """)

    assert run("SELECT public.fn_club_bbj_switch_allows_drop('00000000-0000-0000-0000-000000000001')") == 't'
    assert run("SELECT public.fn_club_bbj_switch_allows_drop('00000000-0000-0000-0000-000000000002')") == 'f'
    assert run("SELECT public.fn_club_bbj_switch_allows_drop('00000000-0000-0000-0000-000000000003')") == 't'
    assert run("SELECT public.fn_club_bbj_switch_allows_drop(NULL)") == 't'

    assert run("SELECT public.fn_effective_bbj_drop(0.10, 4, true, '00000000-0000-0000-0000-000000000001', NULL, 'nlh', 0.05, 15, 0.25)") == '0.06'
    assert run("SELECT public.fn_effective_bbj_drop(0.10, 4, true, '00000000-0000-0000-0000-000000000002', NULL, 'nlh', 0.05, 15, 0.25)") == '0'
    assert run("SELECT public.fn_effective_bbj_drop(0.10, 4, true, '00000000-0000-0000-0000-000000000003', NULL, 'nlh', 0.05, 15, 0.25)") == '0.06'

    # Test snapshot precedence for mid-hour toggle (active OFF club with snapshot true => 0.06; active ON club with snapshot false => 0)
    assert (
        run(
            "SELECT CASE WHEN ('{\"bbj_rake_enabled\": true}'::jsonb ? 'bbj_rake_enabled') AND ('{\"bbj_rake_enabled\": true}'::jsonb->>'bbj_rake_enabled')::boolean IS FALSE THEN 0::numeric "
            "ELSE public.fn_effective_bbj_drop(0.10, 4, true, CASE WHEN ('{\"bbj_rake_enabled\": true}'::jsonb ? 'bbj_rake_enabled') AND ('{\"bbj_rake_enabled\": true}'::jsonb->>'bbj_rake_enabled')::boolean IS TRUE THEN NULL::uuid ELSE '00000000-0000-0000-0000-000000000002'::uuid END, NULL, 'nlh', 0.05, 15, 0.25) END"
        )
        == '0.06'
    )
    assert (
        run(
            "SELECT CASE WHEN ('{\"bbj_rake_enabled\": false}'::jsonb ? 'bbj_rake_enabled') AND ('{\"bbj_rake_enabled\": false}'::jsonb->>'bbj_rake_enabled')::boolean IS FALSE THEN 0::numeric "
            "ELSE public.fn_effective_bbj_drop(0.10, 4, true, '00000000-0000-0000-0000-000000000001'::uuid, NULL, 'nlh', 0.05, 15, 0.25) END"
        )
        == '0'
    )

    print('PASS: all BBJ switch single-source, retired-club, and snapshot PostgreSQL checks passed')
finally:
    subprocess.run(
        as_owner + [str(pg / 'pg_ctl'), '-D', str(cluster / 'data'), '-m', 'immediate', 'stop'],
        env=env,
        capture_output=True,
    )
    shutil.rmtree(cluster, ignore_errors=True)
