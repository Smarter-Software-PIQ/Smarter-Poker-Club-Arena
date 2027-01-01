#!/usr/bin/env python3
"""Pure-logic and formatting helpers for `.github/workflows/backup-engine.yml`.

Extracted from the `refresh:due` and `certify` inline steps so every workflow
run step stays comfortably below GitHub's 21,000-char hard limit (and <= 14,000
chars headroom target) while preserving identical fail-closed/fail-open
semantics and exact log/summary output.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

sys.dont_write_bytecode = True

SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SHA64_RE = re.compile(r"^[0-9a-f]{64}$")
ACTIVE_RUN_STATUSES = ("queued", "in_progress", "waiting", "pending", "requested")
GHOST_QUEUED_MIN_AGE_SECONDS = 600

LEASE_RELEASE_REMOTE_PY = """\
import fcntl, json, os, sys
run_id, attempt = sys.argv[1], sys.argv[2]
lease_path = '/var/lib/club-arena-standby/run-lease.json'
os.makedirs('/var/lock', exist_ok=True)
with open('/var/lock/club-arena-standby-lease.lock', 'w') as lf:
    fcntl.flock(lf, fcntl.LOCK_EX)
    if os.path.exists(lease_path):
        try:
            cur = json.load(open(lease_path))
        except Exception:
            cur = None
        if cur and str(cur.get('runId')) == run_id and str(cur.get('attempt')) == attempt:
            os.unlink(lease_path)
"""


def _load_prequal_module() -> dict:
    local = Path("scripts/ci/read-engine-prequalification.py")
    if local.is_file():
        return runpy.run_path(str(local))
    fallback = Path(__file__).resolve().parents[1] / "ci/read-engine-prequalification.py"
    return runpy.run_path(str(fallback))


def backup_proj12(sha: str) -> str:
    if not SHA40_RE.fullmatch(sha or ""):
        raise ValueError(f"invalid sha: {sha!r}")
    mod = _load_prequal_module()
    raw = mod["backup_projection"](sha)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


def cmd_lease_release_script(_args: argparse.Namespace) -> int:
    sys.stdout.write(LEASE_RELEASE_REMOTE_PY)
    return 0


def cmd_backup_proj(args: argparse.Namespace) -> int:
    print(backup_proj12(args.sha))
    return 0


def cmd_match_prior_failure(args: argparse.Namespace) -> int:
    desc = args.desc or ""
    comp = args.comparable or ""
    serving = args.serving or ""
    control = args.control or ""
    sha = args.sha or ""
    if not (SHA64_RE.fullmatch(comp) and SHA40_RE.fullmatch(serving)):
        return 1
    if f"; installed migrations {comp[:12]} serving {serving[:12]}" not in desc:
        return 1
    cur_proj = backup_proj12(control)
    if " proj " in desc:
        return 0 if desc.endswith(f" proj {cur_proj}") else 1
    return 0 if backup_proj12(sha) == cur_proj else 1


def _append_summary(bullet: str) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY", "")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(f"### Backup Engine\n\n- {bullet}\n")


def cmd_emit_stepdown(args: argparse.Namespace) -> int:
    sha = args.sha
    fallback = args.fallback
    pending = args.pending or ""
    prequal_failed = args.prequal_failed == "1"
    prequal_conclusion = args.prequal_conclusion or "failure"
    prequal_run_id = args.prequal_run_id or ""
    already_failed = args.already_failed == "1"
    already_failed_reason = args.already_failed_reason or ""
    run_suffix = f", run {prequal_run_id}" if prequal_run_id else ""

    if fallback == sha:
        print(
            f"NOT HELD: migration(s) ({pending}) held until the dispatcher's window were "
            f"added above {sha}, which carries none of them; certifying it."
        )
        _append_summary(
            f"NOT HELD `{sha}`: held migration(s) `{pending}` were added above it; "
            "certified as planned."
        )
    elif prequal_failed and not pending:
        print(
            f"STEPPED DOWN: {sha} failed Engine release prequalification "
            f"({prequal_conclusion}{run_suffix}); certifying {fallback}, the newest "
            "shippable commit below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: failed Engine release prequalification "
            f"({prequal_conclusion}{run_suffix}); the newest shippable commit below is "
            f"certified, no status written on `{sha}`."
        )
    elif already_failed:
        print(
            f"STEPPED DOWN: {sha} already failed Backup certification deterministically "
            f"for identical inputs ({already_failed_reason}); certifying {fallback}, the "
            "newest shippable commit below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: already failed Backup certification "
            "deterministically on identical inputs; the newest shippable commit below is "
            f"certified, no status written on `{sha}`."
        )
    else:
        print(
            f"STEPPED DOWN: {sha} carries held migration(s) ({pending}) not installed until "
            f"the dispatcher's window; certifying {fallback}, the newest shippable commit "
            "below it."
        )
        _append_summary(
            f"STEPPED DOWN `{sha}` -> `{fallback}`: held migration(s) `{pending}`; the "
            f"newest shippable commit below is certified, no status written on `{sha}`."
        )
    return 0


def cmd_secs_to_cutoff(_args: argparse.Namespace) -> int:
    mod = _load_prequal_module()
    hours = mod["THREE_HOURLY_START_HOURS"]
    now = int(os.environ.get("O1_NOW_EPOCH") or time.time())
    zone = ZoneInfo("America/Chicago")
    base_hour = ((now // 3600) + 1) * 3600
    for step in range(48):
        start = base_hour + step * 3600
        cutoff = start - 1800
        if cutoff <= now:
            continue
        chicago = datetime.fromtimestamp(start, zone)
        prev_hour = datetime.fromtimestamp(start - 3600, zone).hour
        if chicago.hour in hours and chicago.minute == 0 and prev_hour != chicago.hour:
            print(cutoff - now)
            return 0
    return 1


def cmd_check_divergence(args: argparse.Namespace) -> int:
    sha, main_sha = args.sha, args.main_sha
    mod = _load_prequal_module()
    proj_sha = mod["projection"](sha)
    proj_main = mod["projection"](main_sha)
    mig_sha = subprocess.check_output(
        ["git", "--no-replace-objects", "ls-tree", "-r", sha, "--", "supabase/migrations"],
        text=True,
        timeout=30,
    ).strip()
    mig_main = subprocess.check_output(
        ["git", "--no-replace-objects", "ls-tree", "-r", main_sha, "--", "supabase/migrations"],
        text=True,
        timeout=30,
    ).strip()
    reasons: list[str] = []
    if proj_sha != proj_main:
        reasons.append("control_projection_diverged")
    if mig_sha != mig_main:
        reasons.append("migrations_tree_diverged")
    print(",".join(reasons))
    return 0


def cmd_cert_field(args: argparse.Namespace) -> int:
    data = json.loads(Path(args.path).read_text(encoding="utf-8"))
    val = data.get(args.field) or args.default
    print(val)
    return 0


def parse_iso_epoch(value: object) -> int | None:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return None
    return int(dt.timestamp())


def fetch_run_jobs_total_count(repo: str, run_id: str) -> int | None:
    """Read jobs.total_count for a workflow run via gh api; None when unreadable (fail-closed)."""
    run_id_str = str(run_id).strip()
    if not repo or not run_id_str.isdigit():
        return None
    endpoint = f"repos/{repo}/actions/runs/{run_id_str}/jobs"
    helper = Path("scripts/release/gh-retry.sh")
    if helper.is_file() and os.access(helper, os.X_OK):
        cmd = [str(helper), "--", "gh", "api", endpoint, "--jq", ".total_count"]
    else:
        cmd = ["gh", "api", endpoint, "--jq", ".total_count"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    out = proc.stdout.strip()
    if not out.isdigit():
        return None
    return int(out)


def filter_active_backup_runs(
    runs: list[dict],
    *,
    now: int | None = None,
    jobs_total_count=None,
    ghost_min_age_seconds: int = GHOST_QUEUED_MIN_AGE_SECONDS,
    log=None,
) -> list[dict]:
    """Return active Backup runs while ignoring confirmed ghost-queued orphans (incident 87465f61).

    Fail-closed: a run is skipped ONLY when ALL hold:
      1. status == "queued" and run_id is all ASCII digits
      2. max(created_at, run_started_at, updated_at) parses cleanly and is
         strictly older than ghost_min_age_seconds (600s) relative to `now`;
         for re-runs (run_attempt != 1), at least one of run_started_at or
         updated_at MUST be present and strictly older than 600s (created_at
         is Attempt 1's immutable timestamp in GitHub's REST API)
      3. jobs_total_count(run_id) returns literal integer 0 (unreadable/None stays active)
    """
    now_epoch = int(time.time()) if now is None else int(now)
    kept: list[dict] = []
    for run in runs:
        if not isinstance(run, dict):
            continue
        status = run.get("status")
        if status not in ACTIVE_RUN_STATUSES:
            continue
        if status == "queued" and jobs_total_count is not None:
            run_id = run.get("id")
            run_id_str = str(run_id).strip() if run_id is not None else ""
            created_at = run.get("created_at")
            run_started_at = run.get("run_started_at")
            updated_at = run.get("updated_at")
            created_epoch = parse_iso_epoch(created_at)
            started_epoch = parse_iso_epoch(run_started_at) if run_started_at is not None else None
            updated_epoch = parse_iso_epoch(updated_at) if updated_at is not None else None
            # Fail-closed if an optional timestamp is present but unparseable.
            bad_optional = (
                (run_started_at is not None and started_epoch is None)
                or (updated_at is not None and updated_epoch is None)
            )
            run_attempt = run.get("run_attempt", 1)
            attempt_epochs = [e for e in (started_epoch, updated_epoch) if e is not None]
            if run_attempt != 1 and not attempt_epochs:
                # Re-run without run_started_at/updated_at: cannot prove attempt age.
                bad_optional = True
            epochs = [e for e in (created_epoch, started_epoch, updated_epoch) if e is not None]
            latest_epoch = max(epochs) if epochs and created_epoch is not None else None
            if (
                run_id_str.isdigit()
                and not bad_optional
                and latest_epoch is not None
                and (now_epoch - latest_epoch) > ghost_min_age_seconds
            ):
                count = jobs_total_count(run_id_str)
                if count == 0:
                    if log is not None:
                        log(
                            f"Ignoring ghost-queued backup-engine.yml run {run_id} "
                            f"(queued since {created_at} with 0 jobs)."
                        )
                    continue
        kept.append(run)
    return kept


def cmd_filter_active_backup_runs(args: argparse.Namespace) -> int:
    raw = (
        Path(args.runs).read_text(encoding="utf-8")
        if args.runs and args.runs != "-"
        else sys.stdin.read()
    )
    try:
        doc = json.loads(raw)
    except ValueError:
        return 1
    runs = doc.get("workflow_runs") if isinstance(doc, dict) else None
    if not isinstance(runs, list) or any(not isinstance(r, dict) for r in runs):
        return 1
    now_epoch = int(time.time()) if args.now is None else int(args.now)
    checker = (
        (lambda rid: fetch_run_jobs_total_count(args.repo, rid))
        if args.repo
        else None
    )
    active = filter_active_backup_runs(
        runs,
        now=now_epoch,
        jobs_total_count=checker,
        log=lambda msg: print(msg, file=sys.stderr),
    )
    if args.count_only:
        print(len(active))
    else:
        print(json.dumps({"workflow_runs": active}))
    return 0


# A HOST THAT STOPS ANSWERING IS NO VERDICT (2026-12-18, run 50274149704).
# The Backup host stopped answering mid-soak at 10:50:53Z (the live engine
# went dark in the same second: a provider-level outage, not the build). The
# session ended with ssh's own "Timeout, server ... not responding", no
# certificate was printed, and the run published `failure` "Backup Engine
# refused: see run", which reads as a refusal of the build. ssh exits 255
# only for its own transport errors; with no certificate line and one of
# ssh's transport messages at the end of the session, nothing was learned
# about the build. The caller reports `error` naming the host, which never
# replaces a success and is retried on the next cycle.
CERT_SCHEMA_PREFIX = '{"schema": "club-arena-standby-certificate/v1"'
SSH_TRANSPORT_LOSS = (
    "not responding",
    "Connection timed out",
    "Connection refused",
    "Connection reset by peer",
    "Connection closed by",
    "No route to host",
    "Network is unreachable",
    "Broken pipe",
    "port 22: Operation timed out",
)


def host_lost(session: str, ssh_rc: int) -> bool:
    if ssh_rc != 255:
        return False
    lines = [ln for ln in session.splitlines() if ln.strip()]
    if any(ln.startswith(CERT_SCHEMA_PREFIX) for ln in lines):
        return False
    tail = lines[-3:]
    return any(msg in ln for ln in tail for msg in SSH_TRANSPORT_LOSS)


def cmd_host_lost(args: argparse.Namespace) -> int:
    try:
        session = Path(args.session).read_text(encoding="utf-8", errors="replace")
        rc = int(args.ssh_rc)
    except (OSError, ValueError):
        print("")
        return 0
    print("hostlost" if host_lost(session, rc) else "")
    return 0


def digest_control(control: str, attempts: int = 3, pause: float = 5) -> tuple[str, str]:
    """(sha, why): the commit whose tree names the certified migration set.

    The copy is restored after the run's control commit was chosen, so it can
    hold a Club Arena migration merged in between. Named with the older tree
    that version is taken for another repository's and left out of the digest,
    and the cutover, which reads main's newer tree, then refuses an unchanged
    database (2027-01-01 10:00 Chicago). A file merges before it installs, so
    main read after the soak lists every version the copy can hold. When main
    cannot be read the answer is `control`, and `why` says so: the cutover may
    then refuse, and never accepts more.
    """
    if not SHA40_RE.fullmatch(control or ""):
        return control, "the control commit is not an exact SHA"
    why = ""
    for attempt in range(attempts):
        if attempt:
            time.sleep(pause)
        try:
            subprocess.run(
                ["git", "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"],
                check=True, capture_output=True, timeout=60,
            )
            main_sha = subprocess.check_output(
                ["git", "rev-parse", "--verify", "refs/remotes/origin/main^{commit}"], text=True, timeout=30,
            ).strip()
            subprocess.run(
                ["git", "merge-base", "--is-ancestor", control, main_sha], check=True, capture_output=True, timeout=30,
            )
            return main_sha, ""
        except (OSError, subprocess.SubprocessError) as error:
            why = f"main could not be read or does not contain the control commit ({type(error).__name__})"
    return control, why


def cmd_digest_control(args: argparse.Namespace) -> int:
    sha, why = digest_control(args.control)
    if why:
        print(f"::warning::{why}; the certified migration set is named with {sha}, and a cutover may refuse it.",
              file=sys.stderr)
    print(sha)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    s1 = sub.add_parser("lease-release-script")
    s1.set_defaults(func=cmd_lease_release_script)

    s3 = sub.add_parser("backup-proj")
    s3.add_argument("sha")
    s3.set_defaults(func=cmd_backup_proj)

    s4 = sub.add_parser("match-prior-failure")
    s4.add_argument("--desc", required=True)
    s4.add_argument("--comparable", required=True)
    s4.add_argument("--serving", required=True)
    s4.add_argument("--control", required=True)
    s4.add_argument("--sha", required=True)
    s4.set_defaults(func=cmd_match_prior_failure)

    s5 = sub.add_parser("emit-stepdown")
    s5.add_argument("--sha", required=True)
    s5.add_argument("--fallback", required=True)
    s5.add_argument("--pending", default="")
    s5.add_argument("--prequal-failed", default="0")
    s5.add_argument("--prequal-conclusion", default="")
    s5.add_argument("--prequal-run-id", default="")
    s5.add_argument("--already-failed", default="0")
    s5.add_argument("--already-failed-reason", default="")
    s5.set_defaults(func=cmd_emit_stepdown)

    s6 = sub.add_parser("secs-to-cutoff")
    s6.set_defaults(func=cmd_secs_to_cutoff)

    s7 = sub.add_parser("check-divergence")
    s7.add_argument("sha")
    s7.add_argument("main_sha")
    s7.set_defaults(func=cmd_check_divergence)

    s8 = sub.add_parser("cert-field")
    s8.add_argument("path")
    s8.add_argument("field")
    s8.add_argument("default", nargs="?", default="")
    s8.set_defaults(func=cmd_cert_field)

    s9 = sub.add_parser("filter-active-backup-runs")
    s9.add_argument("--runs", default="-")
    s9.add_argument("--repo", default="")
    s9.add_argument("--now", type=int, default=None)
    s9.add_argument("--count-only", action="store_true")
    s9.set_defaults(func=cmd_filter_active_backup_runs)

    s10 = sub.add_parser("host-lost")
    s10.add_argument("session")
    s10.add_argument("ssh_rc")
    s10.set_defaults(func=cmd_host_lost)

    s11 = sub.add_parser("digest-control")
    s11.add_argument("control")
    s11.set_defaults(func=cmd_digest_control)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
