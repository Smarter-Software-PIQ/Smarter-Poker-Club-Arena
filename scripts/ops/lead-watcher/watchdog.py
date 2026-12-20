#!/usr/bin/env python3
"""Independent watchdog for the Smarter Poker lead watcher.

Deliberately a separate, tiny program: if lead_watcher.py is ever damaged or a bad version is
installed, this still runs, puts the last known good version back, and texts the owner.
It reads only local files and never contacts Meta.
"""
import hashlib
import json
import os
import py_compile
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

HOME = Path(os.environ.get("LEAD_WATCHER_HOME") or Path(__file__).resolve().parent)
MAIN, GOOD = HOME / "lead_watcher.py", HOME / "lead_watcher.good.py"
STATE = HOME / "watchdog2_state.json"


def settings():
    cfg = {"CHANNELS": "mac", "IMESSAGE_TO": ""}
    try:
        for line in (HOME / ".env").read_text().splitlines():
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                cfg[k.strip()] = v.strip()
    except OSError:
        pass
    for k in ("CHANNELS", "IMESSAGE_TO"):
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    return cfg


def tell(title, body):
    cfg = settings()
    with open(HOME / "checks.log", "a") as f:
        f.write(f"{datetime.now().astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')} | WATCHDOG: {title}: {body}\n")
    chans = cfg["CHANNELS"].split(",")
    if "stdout" in chans:
        print(f"--- {title} ---\n{body}\n")
    def osa(lines, *args):
        cmd = ["osascript"]
        for l in lines:
            cmd += ["-e", l]
        try:
            subprocess.run(cmd + list(args), check=True, capture_output=True, timeout=30)
        except Exception:
            pass
    if "mac" in chans:
        osa(["on run argv", 'display notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"',
             "end run"], body, title)
    if "imessage" in chans and cfg["IMESSAGE_TO"]:
        osa(["on run argv", 'tell application "Messages"', "set svc to 1st account whose service type = iMessage",
             "send (item 1 of argv) to participant (item 2 of argv) of svc", "end tell", "end run"],
            f"{title}\n{body}", cfg["IMESSAGE_TO"])


def compiles(path):
    try:
        with tempfile.TemporaryDirectory() as d:
            py_compile.compile(str(path), cfile=os.path.join(d, "x.pyc"), doraise=True)
        return True
    except Exception:
        return False


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None


def roll_back(why):
    """Put the last known good program back. Returns True if it did."""
    if not GOOD.exists() or not compiles(GOOD) or sha(GOOD) == sha(MAIN):
        return False
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    if MAIN.exists():
        shutil.copy(MAIN, HOME / f"lead_watcher.broken-{stamp}.py")
    tmp = HOME / "lead_watcher.restore.tmp"
    shutil.copy(GOOD, tmp)
    os.replace(tmp, MAIN)
    tell("LEAD WATCHER REPAIRED ITSELF",
         f"{why} The last known good version has been put back and lead alerts continue. "
         f"The faulty copy was kept as lead_watcher.broken-{stamp}.py for Claude to look at.")
    return True


def main():
    try:
        st = json.loads(STATE.read_text())
    except (OSError, ValueError):
        st = {}
    now = datetime.now(timezone.utc)

    def quiet(key, hours=6):
        last = st.get(key)
        if last and now - datetime.fromisoformat(last) < timedelta(hours=hours):
            return True
        st[key] = now.isoformat()
        return False

    err = HOME / "errors.log"
    err_size = err.stat().st_size if err.exists() else 0
    grew = err_size > st.get("err_size", 0)
    st["err_size"] = err_size

    if not MAIN.exists() or not compiles(MAIN):
        if not roll_back("The lead watcher program file was damaged."):
            if not quiet("told_damaged"):
                tell("LEAD WATCHER PROGRAM IS DAMAGED",
                     "The program file is damaged and there is no good copy to put back. Leads are NOT alerting. "
                     "Ask Claude to reinstall it.")
    elif grew and roll_back("The newest version of the lead watcher was crashing."):
        pass
    else:
        # Program is intact: let it judge whether its own checks have stalled.
        try:
            r = subprocess.run([sys.executable, str(MAIN), "watchdog"], capture_output=True, text=True, timeout=120)
            if r.stdout:
                print(r.stdout, end="")
            if r.returncode != 0 and not roll_back("The lead watcher could not run its own health check."):
                if not quiet("told_failing"):
                    tell("LEAD WATCHER PROGRAM ERRORS", "Its health check is failing. Run install.sh; if it "
                         "continues, ask Claude and mention errors.log.")
        except subprocess.TimeoutExpired:
            pass
    STATE.write_text(json.dumps(st))
    return 0


if __name__ == "__main__":
    sys.exit(main())
