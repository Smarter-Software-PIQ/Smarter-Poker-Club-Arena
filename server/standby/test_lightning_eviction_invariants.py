import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

STANDBY_DIR = Path(__file__).resolve().parent
TRIALS = STANDBY_DIR / 'standby-trials.sh'
ENGINE = STANDBY_DIR / 'standby-engine.sh'


def find_pg_bin() -> Path | None:
    candidates = []
    if os.environ.get('PG_BIN'):
        candidates.append(Path(os.environ['PG_BIN']))
    candidates.extend([
        Path('/usr/lib/postgresql/17/bin'),
        Path('/opt/homebrew/opt/postgresql@17/bin'),
        Path('/opt/homebrew/bin'),
    ])
    for c in candidates:
        if (c / 'initdb').exists() and (c / 'pg_ctl').exists() and (c / 'psql').exists():
            return c
    return None


def run_trial_fn(call: str, mock_psql_output: str, mock_psql_exit: int = 0) -> subprocess.CompletedProcess:
    script = f"""
set -Eeuo pipefail
source {json.dumps(str(TRIALS))}
psql_db() {{
  cat >/dev/null || true
  printf '%s' {json.dumps(mock_psql_output)}
  return {mock_psql_exit}
}}
{call}
"""
    return subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False)


class LightningEvictionInvariantsUnitTests(unittest.TestCase):
    def test_sql_is_read_only_and_bounded(self):
        src = TRIALS.read_text(encoding='utf-8')
        start = src.index("<<'SQL_LIGHTNING_INVARIANTS'")
        end = src.index('SQL_LIGHTNING_INVARIANTS\n', start + 25)
        sql = src[start:end]
        self.assertIn('SET TRANSACTION READ ONLY;', sql)
        self.assertIn("SET LOCAL statement_timeout = '10s';", sql)
        self.assertIn("SET LOCAL lock_timeout = '2s';", sql)
        self.assertIn('ROLLBACK;', sql)
        self.assertNotIn('COMMIT;', sql)
        self.assertNotRegex(sql, r'\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)\b')

    def test_cmd_certify_invokes_check_and_embeds_verdict(self):
        src = ENGINE.read_text(encoding='utf-8')
        certify = src[src.index('cmd_certify() {'):]
        self.assertIn('lightning_invariants_check=$(check_lightning_eviction_invariants)', certify)
        self.assertIn("record 'lightning_eviction_invariants_failed'", certify)
        self.assertIn("record 'lightning_eviction_invariants_unreadable'", certify)
        self.assertIn('"lightningEvictionInvariants": json.loads(sys.argv[13])', certify)

    def test_passes_on_zero_violations(self):
        payload = json.dumps({
            'status': 'pass',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'strandedSamples': [],
            'stalledSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)['status'], 'pass')

    def test_passes_when_not_armed(self):
        payload = json.dumps({
            'status': 'not_armed',
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 0,
            'strandedSamples': [],
            'stalledSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)['status'], 'not_armed')

    def test_fails_when_stranded_anchor_detected(self):
        payload = json.dumps({
            'status': 'fail',
            'strandedAnchorSeats': 1,
            'stalledBlindOffSessions': 0,
            'strandedSamples': [{'user_id': 'u1', 'exit_reason': 'disconnect_expired'}],
            'stalledSamples': [],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 1)
        out = json.loads(res.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['strandedAnchorSeats'], 1)
        self.assertIn('strandedAnchorSeats=1', res.stderr)

    def test_fails_when_stalled_blind_off_detected(self):
        payload = json.dumps({
            'status': 'pass',  # Even if raw status lied, count > 0 must fail closed.
            'strandedAnchorSeats': 0,
            'stalledBlindOffSessions': 2,
            'strandedSamples': [],
            'stalledSamples': [{'player_id': 'p1', 'hands_owed': 7}],
        })
        res = run_trial_fn('check_lightning_eviction_invariants', payload)
        self.assertEqual(res.returncode, 1)
        out = json.loads(res.stdout)
        self.assertEqual(out['status'], 'fail')
        self.assertEqual(out['stalledBlindOffSessions'], 2)

    def test_fails_closed_on_psql_error_or_malformed_json(self):
        res_err = run_trial_fn('check_lightning_eviction_invariants', '', mock_psql_exit=2)
        self.assertEqual(res_err.returncode, 2)
        self.assertEqual(json.loads(res_err.stdout)['status'], 'unreadable')

        res_bad = run_trial_fn('check_lightning_eviction_invariants', 'not-json')
        self.assertEqual(res_bad.returncode, 2)
        self.assertEqual(json.loads(res_bad.stdout)['status'], 'unreadable')


class LightningEvictionInvariantsPg17Tests(unittest.TestCase):
    def test_real_sql_against_throwaway_postgres_17(self):
        pg_bin = find_pg_bin()
        if pg_bin is None:
            self.skipTest('PostgreSQL 17 binaries not present')

        base = os.environ.get('TMPDIR') or tempfile.gettempdir()
        workdir = Path(tempfile.mkdtemp(prefix='sb-lg-', dir=base))
        port = str(46000 + (os.getpid() % 10000))
        user = os.environ.get('USER') or 'postgres'
        started = False
        try:
            subprocess.run(
                [str(pg_bin / 'initdb'), '-D', str(workdir / 'data'), '-A', 'trust', '--no-locale', '-U', user],
                check=True, capture_output=True, text=True,
            )
            subprocess.run(
                [
                    str(pg_bin / 'pg_ctl'), '-D', str(workdir / 'data'),
                    '-l', str(workdir / 'pg.log'),
                    '-o', f"-k {workdir} -p {port} -c listen_addresses='' -c shared_memory_type=mmap",
                    '-w', 'start',
                ],
                check=True, capture_output=True, text=True,
            )
            started = True
            psql_base = [str(pg_bin / 'psql'), '-h', str(workdir), '-p', port, '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']

            def run_check() -> subprocess.CompletedProcess:
                script = f"""
set -Eeuo pipefail
source {json.dumps(str(TRIALS))}
psql_db() {{
  {json.dumps(str(pg_bin / 'psql'))} -h {json.dumps(str(workdir))} -p {json.dumps(port)} -U {json.dumps(user)} -d postgres -v ON_ERROR_STOP=1 "$@"
}}
check_lightning_eviction_invariants
"""
                return subprocess.run(['bash', '-c', script], capture_output=True, text=True, check=False)

            # 1. Empty database without Lightning tables -> not_armed (exit 0).
            r0 = run_check()
            self.assertEqual(r0.returncode, 0, r0.stderr)
            self.assertEqual(json.loads(r0.stdout)['status'], 'not_armed')

            # 2. Install minimal production-shape Lightning tables and verify clean pass.
            schema_sql = """
CREATE TABLE public.cash_games (id uuid PRIMARY KEY, cluster_mode text, lightning_enabled boolean);
CREATE TABLE public.tables (id uuid PRIMARY KEY, cluster_id uuid, status text DEFAULT 'active', is_deleted boolean DEFAULT false);
CREATE TABLE public.table_seats (
  id uuid PRIMARY KEY, table_id uuid, user_id uuid, seat_number integer,
  stack numeric, joined_at timestamptz, left_at timestamptz, is_sitting_out boolean DEFAULT false
);
CREATE TABLE public.cash_player_session (
  id uuid PRIMARY KEY, player_id uuid, table_id uuid, baseline numeric,
  opened_at timestamptz, closed_at timestamptz,
  hr_hands_required integer DEFAULT 0, hr_hands_played integer DEFAULT 0,
  hr_completed boolean DEFAULT false, hr_blind_off boolean DEFAULT false, hr_started_at timestamptz,
  hr_big_win_required integer DEFAULT 0, hr_big_win_played integer DEFAULT 0
);
CREATE TABLE public.lightning_pool_session (
  id uuid PRIMARY KEY, cluster_id uuid, player_id uuid, anchor_seat_id uuid,
  cash_player_session_id uuid, entered_at timestamptz, exited_at timestamptz,
  exit_reason text, updated_at timestamptz
);
CREATE TABLE public.lightning_instance (id uuid PRIMARY KEY, cluster_id uuid, hand_id uuid, state text);
CREATE TABLE public.lightning_hand (hand_id uuid PRIMARY KEY, cluster_id uuid, settled_at timestamptz);
CREATE TABLE public.lightning_hand_player (hand_id uuid, player_id uuid);

INSERT INTO public.cash_games VALUES ('70000000-0000-4000-8000-000000000001', 'lightning', true);
INSERT INTO public.tables VALUES ('30000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', 'active', false);
INSERT INTO public.lightning_hand VALUES
  ('80000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', clock_timestamp() - interval '20 minutes'),
  ('80000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', clock_timestamp() - interval '1 minute');
"""
            subprocess.run(psql_base, input=schema_sql, check=True, capture_output=True, text=True)
            r1 = run_check()
            self.assertEqual(r1.returncode, 0, r1.stderr)
            self.assertEqual(json.loads(r1.stdout)['status'], 'pass')

            # 3. Seed 1 stranded anchor seat (pool closed 10m ago, not in live hand) + 1 stalled blind-off (>20m, 0 hands in 15m).
            seed_violations = """
INSERT INTO public.table_seats VALUES
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 1, 75.00, clock_timestamp() - interval '30 minutes', NULL, false),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 2, 90.00, clock_timestamp() - interval '30 minutes', NULL, false);
INSERT INTO public.cash_player_session VALUES
  ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 50.00, clock_timestamp() - interval '30 minutes', NULL, 0, 0, false, false, NULL, 0, 0),
  ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 50.00, clock_timestamp() - interval '30 minutes', NULL, 10, 3, false, true, clock_timestamp() - interval '25 minutes', 0, 0);
INSERT INTO public.lightning_pool_session VALUES
  ('60000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', clock_timestamp() - interval '25 minutes', clock_timestamp() - interval '10 minutes', 'disconnect_expired', clock_timestamp() - interval '10 minutes'),
  ('60000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', '50000000-0000-4000-8000-000000000002', clock_timestamp() - interval '25 minutes', NULL, NULL, clock_timestamp() - interval '20 minutes');
"""
            subprocess.run(psql_base, input=seed_violations, check=True, capture_output=True, text=True)
            r2 = run_check()
            self.assertEqual(r2.returncode, 1)
            out2 = json.loads(r2.stdout)
            self.assertEqual(out2['status'], 'fail')
            self.assertEqual(out2['strandedAnchorSeats'], 1)
            self.assertEqual(out2['stalledBlindOffSessions'], 1)

            # 4. Put player 1 in a live Lightning hand and give player 2 a recent dealt hand -> 0 violations!
            resolve_sql = """
INSERT INTO public.lightning_instance VALUES ('90000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000003', 'dealing');
INSERT INTO public.lightning_hand_player VALUES
  ('80000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001'),
  ('80000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002');
"""
            subprocess.run(psql_base, input=resolve_sql, check=True, capture_output=True, text=True)
            r3 = run_check()
            self.assertEqual(r3.returncode, 0, r3.stderr)
            out3 = json.loads(r3.stdout)
            self.assertEqual(out3['status'], 'pass')
            self.assertEqual(out3['strandedAnchorSeats'], 0)
            self.assertEqual(out3['stalledBlindOffSessions'], 0)
        finally:
            if started:
                subprocess.run(
                    [str(pg_bin / 'pg_ctl'), '-D', str(workdir / 'data'), '-m', 'immediate', '-w', 'stop'],
                    capture_output=True, text=True, check=False,
                )
            shutil.rmtree(workdir, ignore_errors=True)


if __name__ == '__main__':
    unittest.main()
