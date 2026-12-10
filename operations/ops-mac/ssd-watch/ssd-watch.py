#!/usr/bin/env python3
"""ssd-watch.py: raise a Production Alerts event when an external SSD volume disappears or SSD2 runs low.

Owner direction 2026-11-20: SSD1 vanished at 5:53 PM Chicago and every lane found out by failing. This one-shot check
runs ssd-paths.py json (read-only), compares with the previous run, and records:
  SsdVolumeUnusable  firing   when a volume reported usable last run (or never seen) is now unusable
  SsdVolumeUnusable  resolved when it is usable again
  Ssd2LowFreeSpace   firing / resolved around SSD2 work free < 20 GiB (--min-free-gib)
through public.fn_record_operational_alert (the Production Alerts intake; target_task_id = the Production Alerts chat),
sent with SUPABASE_ACCESS_TOKEN from the environment over the Supabase Management API, or through
~/.smarter-poker/ops/db.sh when that token is absent.

Usage:  ssd-watch.py [--dry-run] [--input FILE] [--state FILE] [--min-free-gib N]
  --dry-run   print the SQL it would send; send nothing (state is still updated, use a temp --state for tests)
  --input     read the ssd-paths json from FILE instead of running ssd-paths.py (tests)
Exit 0 = all volumes usable and SSD2 above the floor; 1 = at least one condition firing; 2 = the check itself failed.
A send that fails is kept in the state file and resent under the same event key on the next run.
Manual or scheduled use only: this file installs nothing. To schedule, see the README block at the end of this file.
"""
import json, os, subprocess, sys, urllib.request, urllib.error
from datetime import datetime, timezone

REF = "kuklfnapbkmacvwxktbh"
SOURCE = "mac-studio.ssd-watch"
TARGET_TASK = "01a09b86-5ba8-7290-8657-1041f13dd3ca"  # Production Alerts chat
HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_STATE = os.path.expanduser("~/.smarter-poker/ssd-watch-state.json")

def lit(s):
    return "'" + str(s).replace("'", "''") + "'"

def probe_diskutil():
    """Presence + free space from diskutil only. Never opens a file on an external
    volume: background jobs (launchd/cron) that read a file there hit the macOS
    removable-volume consent prompt and hang (seen 2026-11-20). Same output shape as
    ssd-paths.py json for the fields this watch uses."""
    import importlib.util, plistlib
    spec = importlib.util.spec_from_file_location("ssd_paths", os.path.join(HERE, "ssd-paths.py"))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    vols = {}
    for key, (uuid, identity, _suffix) in mod.VOLUMES.items():
        try:
            p = subprocess.run(["/usr/sbin/diskutil", "info", "-plist", uuid], capture_output=True, timeout=20)
            if p.returncode != 0:
                raise ValueError("diskutil info failed (volume not attached)")
            d = plistlib.loads(p.stdout)
            if str(d.get("VolumeUUID", "")).upper() != uuid: raise ValueError("volume UUID mismatch")
            if d.get("Internal") is not False: raise ValueError("not external media")
            if not d.get("MountPoint"): raise ValueError("volume not mounted")
            if not d.get("WritableVolume", d.get("Writable", False)): raise ValueError("volume not writable")
            free = d.get("APFSContainerFree") or d.get("FreeSpace") or 0
            vols[key] = {"usable": True, "uuid": uuid, "identity": identity, "mount": d.get("MountPoint"),
                         "device": d.get("DeviceNode"), "freeBytes": int(free)}
        except (OSError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException) as exc:
            vols[key] = {"usable": False, "uuid": uuid, "error": str(exc)}
    return {"volumes": vols}

def read_paths(input_file):
    if input_file:
        return json.load(open(input_file))
    return probe_diskutil()

def conditions(paths, min_free_gib):
    """{condition_key: (alertname, payload)} for everything wrong right now."""
    out = {}
    for name, v in sorted((paths.get("volumes") or {}).items()):
        if not v.get("usable"):
            out["volume:" + name] = ("SsdVolumeUnusable", {"volume": name, "uuid": v.get("uuid"), "error": (v.get("error") or "")[:300]})
    w = (paths.get("volumes") or {}).get("ssd2_work") or {}
    if w.get("usable") and isinstance(w.get("freeBytes"), (int, float)) and w["freeBytes"] < min_free_gib * 2**30:
        out["ssd2-free"] = ("Ssd2LowFreeSpace", {"volume": "ssd2_work", "path": w.get("path"),
                            "free_gib": round(w["freeBytes"] / 2**30, 1), "floor_gib": min_free_gib})
    return out

def sql_for(alertname, key, status, severity, payload):
    payload = dict(payload, target_task_id=TARGET_TASK, host="smarterpokers-mac-studio-local",
                   guide="/Users/smarter.poker/Documents/MAC-STORAGE.md")
    return ("select public.fn_record_operational_alert(" + ", ".join(
        [lit(SOURCE), lit(key), lit(alertname), lit(status), lit(severity), lit(json.dumps(payload)) + "::jsonb"]) + ") id")

def send(sql):
    tok = os.environ.get("SUPABASE_ACCESS_TOKEN")
    if not tok:
        # 2026-12-07: the token left ~/.zshenv and this check stopped reporting. The ops heartbeat's database helper
        # works on this Mac without it, so use that; only its failure means nothing was sent.
        r = subprocess.run([os.path.expanduser("~/.smarter-poker/ops/db.sh"), "-v", "ON_ERROR_STOP=1", "-f", "-"],
                           input=sql + ";\n", capture_output=True, text=True, timeout=60)
        if r.returncode:
            raise SystemExit("not sent: no SUPABASE_ACCESS_TOKEN and ops/db.sh failed: " + (r.stderr or r.stdout)[-200:])
        return r.stdout.strip()
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{REF}/database/query",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json", "User-Agent": "ssd-watch/1"})
    return urllib.request.urlopen(req, timeout=60).read().decode()

def save_state(state_file, opened, pending, now):
    os.makedirs(os.path.dirname(state_file) or ".", exist_ok=True)
    tmp = state_file + ".new"
    with open(tmp, "w") as f:
        json.dump({"open": opened, "pending": pending, "checked_at": now}, f)
    os.replace(tmp, state_file)

def main(argv):
    dry, input_file, state_file, floor = False, None, DEFAULT_STATE, 20.0
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--dry-run": dry = True
        elif a == "--input": i += 1; input_file = argv[i]
        elif a == "--state": i += 1; state_file = argv[i]
        elif a == "--min-free-gib": i += 1; floor = float(argv[i])
        else: raise SystemExit("unknown argument " + a)
        i += 1
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    try:
        state = json.load(open(state_file))
    except (OSError, ValueError):
        state = {"open": {}}
    current = conditions(read_paths(input_file), floor)
    opened = state.get("open", {})
    # Events whose send did not finish on an earlier run, oldest first, each with the event key it was
    # first given. 2026-12-10: under load 71 a db.sh send timed out after the row had already landed;
    # the run died before saving state, so the episode was never recorded as open and its recovery
    # sent no resolve (alerts 455278, 455282 stayed firing). Now every transition is saved with its
    # key before anything is sent, and a failed send is resent next run under the same key, which
    # fn_record_operational_alert deduplicates on (source, event_key).
    pending = [list(ev) for ev in state.get("pending", [])]
    for key, (alertname, payload) in current.items():
        if key not in opened:  # new episode
            opened[key] = {"since": now, "alertname": alertname}
            pending.append([alertname, f"{key}:{now}:firing", "firing", "critical" if alertname == "SsdVolumeUnusable" else "warning",
                            dict(payload, since=now)])
    for key in [k for k in opened if k not in current]:
        ep = opened.pop(key)
        pending.append([ep["alertname"], f"{key}:{ep['since']}:resolved", "resolved",
                        "critical" if ep["alertname"] == "SsdVolumeUnusable" else "warning",
                        {"condition": key, "since": ep["since"], "cleared_at": now}])
    save_state(state_file, opened, pending, now)
    while pending:
        ev = pending[0]
        sql = sql_for(*ev)
        if dry:
            print("DRY-RUN would send:", sql)
        else:
            print("sent:", ev[0], ev[2], ev[1], send(sql)[:120])
        pending.pop(0)
        save_state(state_file, opened, pending, now)
    print(f"{now} ssd-watch: {len(current)} condition(s) firing: {', '.join(sorted(current)) or 'none'}")
    return 1 if current else 0

if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as e:
        print(f"ssd-watch failed: {e.__class__.__name__}: {e}"[:400], file=sys.stderr)
        sys.exit(2)

# README (scheduling; not installed by this file):
#   Every 5 minutes from the owner's account, e.g. a user LaunchAgent running
#   /bin/zsh -lc 'python3 /Users/smarter.poker/Documents/ssd-tools/ssd-watch.py >> ~/.smarter-poker/ssd-watch.log 2>&1'
#   (zsh -l so ~/.zshenv supplies SUPABASE_ACCESS_TOKEN). Test first with:
#   python3 ssd-watch.py --dry-run --state /tmp/ssd-watch-test.json
