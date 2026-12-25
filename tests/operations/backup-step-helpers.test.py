#!/usr/bin/env python3
"""Unit tests for scripts/release/backup-step-helpers.py."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "release" / "backup-step-helpers.py"


def run_helper(*args: str, env_extra: dict[str, str] | None = None, cwd: Path = ROOT) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        [sys.executable, "-B", str(SCRIPT), *args],
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )


class BackupStepHelpersTests(unittest.TestCase):
    def test_lease_release_script_contains_flock_and_unlink(self) -> None:
        r = run_helper("lease-release-script")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("club-arena-standby-lease.lock", r.stdout)
        self.assertIn("os.unlink(lease_path)", r.stdout)

    def test_secs_to_cutoff_computes_positive_seconds_for_fixed_epoch(self) -> None:
        # 2026-11-20T21:00:00Z = 15:00 CST -> next cycle 16:00 CST (22:00Z), cutoff 21:30Z -> 1800s
        r = run_helper("secs-to-cutoff", env_extra={"O1_NOW_EPOCH": "1795208400"})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "1800")

    def test_cert_field_extracts_or_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "certificate.json"
            p.write_text(json.dumps({"rehearsedServingSha": "b" * 40}), encoding="utf-8")
            r = run_helper("cert-field", str(p), "rehearsedServingSha", "none")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "b" * 40)

            r2 = run_helper("cert-field", str(p), "missingField", "none")
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertEqual(r2.stdout.strip(), "none")

    def test_emit_stepdown_writes_exact_stdout_and_summary(self) -> None:
        sha = "a" * 40
        fb = "b" * 40
        with tempfile.TemporaryDirectory() as tmp:
            summary = Path(tmp) / "summary.md"
            r = run_helper(
                "emit-stepdown",
                "--sha", sha,
                "--fallback", fb,
                "--pending", "20261202010101",
                env_extra={"GITHUB_STEP_SUMMARY": str(summary)},
            )
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn(f"STEPPED DOWN: {sha} carries held migration(s) (20261202010101)", r.stdout)
            self.assertIn(f"STEPPED DOWN `{sha}` -> `{fb}`: held migration(s) `20261202010101`", summary.read_text(encoding="utf-8"))

            summary.write_text("", encoding="utf-8")
            r2 = run_helper(
                "emit-stepdown",
                "--sha", sha,
                "--fallback", sha,
                "--pending", "20261202010101",
                env_extra={"GITHUB_STEP_SUMMARY": str(summary)},
            )
            self.assertEqual(r2.returncode, 0, r2.stderr)
            self.assertIn(f"NOT HELD: migration(s) (20261202010101) held until the dispatcher's window were added above {sha}", r2.stdout)
            self.assertIn(f"NOT HELD `{sha}`", summary.read_text(encoding="utf-8"))

    def test_backup_proj_and_check_divergence_and_match_prior_failure(self) -> None:
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=str(ROOT), text=True).strip()
        r_proj = run_helper("backup-proj", head)
        self.assertEqual(r_proj.returncode, 0, r_proj.stderr)
        proj12 = r_proj.stdout.strip()
        self.assertEqual(len(proj12), 12)

        r_div = run_helper("check-divergence", head, head)
        self.assertEqual(r_div.returncode, 0, r_div.stderr)
        self.assertEqual(r_div.stdout.strip(), "")

        comp = "c" * 64
        serv = "d" * 40
        desc_match = f"Backup Engine refused: soak; installed migrations {comp[:12]} serving {serv[:12]} proj {proj12}"
        r_ok = run_helper(
            "match-prior-failure",
            "--desc", desc_match,
            "--comparable", comp,
            "--serving", serv,
            "--control", head,
            "--sha", head,
        )
        self.assertEqual(r_ok.returncode, 0, r_ok.stderr)

        desc_mismatch = f"Backup Engine refused: soak; installed migrations {comp[:12]} serving {serv[:12]} proj 000000000000"
        r_no = run_helper(
            "match-prior-failure",
            "--desc", desc_mismatch,
            "--comparable", comp,
            "--serving", serv,
            "--control", head,
            "--sha", head,
        )
        self.assertEqual(r_no.returncode, 1)


    # A HOST THAT STOPS ANSWERING IS NO VERDICT (2026-12-18, run 50274149704).
    def _host_lost(self, session: str, rc: str) -> str:
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "certificate.out"
            path.write_text(session, encoding="utf-8")
            r = run_helper("host-lost", str(path), rc)
            self.assertEqual(r.returncode, 0, r.stderr)
            return r.stdout.strip()

    DEC18_TAIL = (
        "[2026-12-18T10:44:17Z] run: f1247e4cc4e86cf2d3891c7ec7f651171cdaf567\n"
        "[2026-12-18T10:49:57Z] certify f1247e4cc4e8: forward rehearsal ok in 505s (adopt=16s)\n"
        "Timeout, server 49.13.232.218 not responding.\n"
    )

    def test_host_lost_mid_soak_is_no_verdict(self) -> None:
        self.assertEqual(self._host_lost(self.DEC18_TAIL, "255"), "hostlost")

    def test_connect_timeout_before_anything_ran_is_no_verdict(self) -> None:
        session = "ssh: connect to host 49.13.232.218 port 22: Connection timed out\n"
        self.assertEqual(self._host_lost(session, "255"), "hostlost")

    def test_a_refusal_from_the_host_is_never_host_lost(self) -> None:
        # standby-engine exits 1 with a certificate: the build was judged.
        session = 'standby-engine: FAIL soak\n{"schema": "club-arena-standby-certificate/v1", "reasons": ["soak_failed"]}\n'
        self.assertEqual(self._host_lost(session, "1"), "")

    def test_a_certificate_then_a_dropped_session_is_still_a_verdict(self) -> None:
        session = '{"schema": "club-arena-standby-certificate/v1", "reasons": ["soak_failed"]}\nConnection closed by 49.13.232.218 port 22\n'
        self.assertEqual(self._host_lost(session, "255"), "")

    def test_remote_failure_text_with_a_nonssh_exit_is_not_host_lost(self) -> None:
        # The remote command's own exit status reaches us unchanged; only 255 is ssh's.
        session = "curl: (28) Connection timed out after 5000 milliseconds\n"
        self.assertEqual(self._host_lost(session, "1"), "")

    def test_unreadable_inputs_fail_closed_to_a_refusal(self) -> None:
        r = run_helper("host-lost", "/nonexistent/certificate.out", "255")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "")
        self.assertEqual(self._host_lost("Timeout, server x not responding.\n", "abc"), "")


if __name__ == "__main__":
    unittest.main()
