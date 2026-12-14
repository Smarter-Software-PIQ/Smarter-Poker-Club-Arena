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
  --dry-run   print the SQL it would send; send nothing and do not change saved state
  --input     read the ssd-paths json from FILE instead of running ssd-paths.py (tests)
Exit 0 = all volumes usable and SSD2 above the floor; 1 = at least one condition firing; 2 = the check itself failed.
A send that fails is kept in the state file and resent under the same event key on the next run.
Manual or scheduled use only: this file installs nothing. To schedule, see the README block at the end of this file.
"""
import contextlib, fcntl, json, math, os, subprocess, sys, urllib.request, urllib.error
from datetime import datetime, timezone

REF = "kuklfnapbkmacvwxktbh"
SOURCE = "mac-studio.ssd-watch"
TARGET_TASK = "01a09b86-5ba8-7290-8657-1041f13dd3ca"  # Production Alerts chat
HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_STATE = os.path.expanduser("~/.smarter-poker/ssd-watch-state.json")
# A PROBE THAT DID NOT ANSWER IS NOT A DRIVE THAT FAILED (2026-12-11). Every
# SsdVolumeUnusable in the 30 days to 2026-12-10 (alerts 455249, 455274-455276,
# 455278, 455282; incident 126cb728) was `diskutil info` timing out at 20 s while
# the host load average was 80 to 231. The heartbeat's independent df reading at
# the same minutes showed every volume mounted with unchanged free space. A
# timeout is therefore UNKNOWN: it neither opens nor clears an episode. Only a
# probe that stays unresponsive this long is raised, and the alert says so.
UNRESPONSIVE_ESCALATE_SECONDS = 30 * 60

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
            # Zero is a real observation; a missing value is unknown. Neither
            # a fallback to another field nor a made-up zero proves capacity.
            free = d.get("APFSContainerFree", d.get("FreeSpace"))
            free = int(free) if isinstance(free, (int, float)) and not isinstance(free, bool) and math.isfinite(free) and free >= 0 else None
            vols[key] = {"usable": True, "uuid": uuid, "identity": identity, "mount": d.get("MountPoint"),
                         "device": d.get("DeviceNode"), "freeBytes": free}
        except subprocess.TimeoutExpired:
            vols[key] = {"usable": None, "unresponsive": True, "uuid": uuid,
                         "error": "diskutil info did not answer within 20 s"}
        except (OSError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException) as exc:
            vols[key] = {"usable": False, "uuid": uuid, "error": str(exc)}
    return {"volumes": vols}

def read_paths(input_file):
    if input_file:
        with open(input_file) as observation:
            return json.load(observation)
    return probe_diskutil()

def is_unresponsive(v):
    return isinstance(v, dict) and v.get('usable') is None and v.get('unresponsive') is True

def conditions(paths, min_free_gib, unresponsive_since=None, now=None):
    """{condition_key: (alertname, payload)} for everything wrong right now.

    unresponsive_since maps a volume whose probe did not answer to the first
    observation of that; it is raised only once that is UNRESPONSIVE_ESCALATE_SECONDS old."""
    if not isinstance(paths, dict) or not isinstance(paths.get('volumes'), dict) or not paths['volumes']:
        raise ValueError('volume observation is missing or invalid; retain all open episodes')
    unresponsive_since = unresponsive_since or {}
    out = {}
    for name, v in sorted((paths.get("volumes") or {}).items()):
        if is_unresponsive(v):
            since = unresponsive_since.get(name)
            if since and now is not None:
                started = datetime.fromisoformat(since.replace('Z', '+00:00'))
                waited = (now - started).total_seconds()
                if waited >= UNRESPONSIVE_ESCALATE_SECONDS:
                    out["volume:" + name] = ("SsdVolumeUnusable", {"volume": name, "uuid": v.get("uuid"),
                        "error": f"diskutil has not answered for {int(waited // 60)} min (since {since}); "
                                 "the drive's state is unknown, not measured unusable"})
            continue
        if not isinstance(v, dict) or not isinstance(v.get('usable'), bool):
            raise ValueError('volume observation has no known usability: ' + name)
        if not v.get("usable"):
            out["volume:" + name] = ("SsdVolumeUnusable", {"volume": name, "uuid": v.get("uuid"), "error": (v.get("error") or "")[:300]})
    w = (paths.get("volumes") or {}).get("ssd2_work") or {}
    free = w.get('freeBytes')
    if (w.get("usable") and isinstance(free, (int, float)) and not isinstance(free, bool)
            and math.isfinite(free) and 0 <= free < min_free_gib * 2**30):
        out["ssd2-free"] = ("Ssd2LowFreeSpace", {"volume": "ssd2_work", "path": w.get("path"),
                            "free_gib": round(w["freeBytes"] / 2**30, 1), "floor_gib": min_free_gib})
    return out

def is_cleared(key, paths, floor):
    """A missing measurement never proves recovery of an existing episode."""
    volumes = paths['volumes']
    if key.startswith('volume:'):
        return volumes.get(key[len('volume:'):], {}).get('usable') is True
    if key == 'ssd2-free':
        work = volumes.get('ssd2_work', {})
        free = work.get('freeBytes')
        return (work.get('usable') is True and isinstance(free, (int, float))
                and not isinstance(free, bool) and math.isfinite(free)
                and free >= floor * 2**30)
    return False

def sql_for(alertname, key, status, severity, payload):
    payload = dict(payload, target_task_id=TARGET_TASK, host="smarterpokers-mac-studio-local",
                   guide="/Users/smarter.poker/Documents/MAC-STORAGE.md")
    if status == 'resolved':
        # Non-Alertmanager intake identifies an episode by its original inbox
        # row. Appending ':resolved' creates a different row and cannot prove
        # the firing resolved (incident 126cb728). End that exact original row
        # atomically; retain its source evidence and investigation status.
        if not key.endswith(':resolved') or not payload.get('since') or not payload.get('cleared_at'):
            raise ValueError('a resolve requires the original key and observed recovery time')
        original_key = key[:-len(':resolved')] + ':firing'
        condition = payload.get('condition', '')
        volume = condition[len('volume:'):] if condition.startswith('volume:') else 'ssd2_work' if condition == 'ssd2-free' else None
        if not volume:
            raise ValueError('resolve condition is not a known volume condition')
        if key != condition + ':' + payload['since'] + ':resolved':
            raise ValueError('resolve key does not identify this original condition and episode')
        started = datetime.fromisoformat(payload['since'].replace('Z', '+00:00'))
        cleared = datetime.fromisoformat(payload['cleared_at'].replace('Z', '+00:00'))
        if started.tzinfo is None or cleared.tzinfo is None or cleared < started:
            raise ValueError('recovery time must be zoned and cannot precede the firing')
        evidence = json.dumps({'resolved_at': payload['cleared_at'],
                               'resolution': 'ssd-watch measured this condition clear',
                               'resolution_evidence': {'condition': condition, 'since': payload['since']}})
        # Exact equality, row lock and original since/volume checks prevent a
        # late recovery from clearing a later fault or another drive. A lost
        # acknowledgement can retry this same transition without new effects.
        body = ("DECLARE original public.operational_alert_events%ROWTYPE; BEGIN "
                "SELECT * INTO STRICT original FROM public.operational_alert_events WHERE source=" + lit(SOURCE) +
                " AND event_key=" + lit(original_key) + " AND alertname=" + lit(alertname) + " FOR UPDATE; "
                "IF original.payload->>'since' IS DISTINCT FROM " + lit(payload['since']) +
                " OR original.payload->>'volume' IS DISTINCT FROM " + lit(volume) +
                " THEN RAISE EXCEPTION 'SSD_RECOVERY_IDENTITY_MISMATCH'; END IF; "
                "IF original.status NOT IN ('firing','resolved') THEN RAISE EXCEPTION 'SSD_RECOVERY_STATE_MISMATCH'; END IF; "
                "IF original.status='firing' THEN UPDATE public.operational_alert_events SET status='resolved', "
                "payload=payload || " + lit(evidence) + "::jsonb WHERE id=original.id; END IF; "
                "END;")
        return 'DO ' + lit(body)
    payload['labels'] = {'host': 'ops-mac-studio', 'scope_id': 'ssd:' + payload['volume']}
    payload['detected_at'] = payload['since']
    payload['alert'] = {'annotations': {'summary': (payload['volume'] + ': ' +
                        (payload.get('error') or 'free space below the configured floor'))[:300]}}
    # A retry is delivery of the original observation, not proof that the fault
    # is still happening now. The generic writer bumps delivery_count and the
    # controller treats that as a new firing at receipt time. If a prior send
    # committed but lost its acknowledgement, that bump would make the queued
    # recovery look older than the firing and reject it. Reuse the original row
    # without a new delivery; serialize same-key attempts even across timeouts.
    record = "public.fn_record_operational_alert(" + ", ".join(
        [lit(SOURCE), lit(key), lit(alertname), lit(status), lit(severity), lit(json.dumps(payload)) + "::jsonb"]) + ")"
    body = ("DECLARE original public.operational_alert_events%ROWTYPE; BEGIN "
            "PERFORM pg_advisory_xact_lock(hashtextextended(" + lit(SOURCE + ':' + key) + ",0)); "
            "SELECT * INTO original FROM public.operational_alert_events WHERE source=" + lit(SOURCE) +
            " AND event_key=" + lit(key) + " FOR UPDATE; "
            "IF FOUND THEN IF original.alertname IS DISTINCT FROM " + lit(alertname) +
            " OR original.payload->>'since' IS DISTINCT FROM " + lit(payload['since']) +
            " OR original.payload->>'volume' IS DISTINCT FROM " + lit(payload['volume']) +
            " THEN RAISE EXCEPTION 'SSD_FIRING_IDENTITY_MISMATCH'; END IF; "
            "ELSE PERFORM " + record + "; END IF; END;")
    return 'DO ' + lit(body)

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

def save_state(state_file, opened, pending, now, unresponsive=None):
    os.makedirs(os.path.dirname(state_file) or ".", exist_ok=True)
    tmp = state_file + ".new"
    with open(tmp, "w") as f:
        json.dump({"open": opened, "pending": pending, "unresponsive": unresponsive or {}, "checked_at": now}, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, state_file)
    # A rename must be durable before delivery too, not only its file contents.
    directory = os.open(os.path.dirname(os.path.abspath(state_file)), os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)

@contextlib.contextmanager
def locked_state(state_file, dry):
    if dry:
        yield
        return
    os.makedirs(os.path.dirname(state_file) or '.', exist_ok=True)
    with open(state_file + '.lock', 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('another ssd-watch run owns this state') from None
        yield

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
    if not math.isfinite(floor) or floor <= 0:
        raise ValueError('the free-space floor must be a positive finite number')
    with locked_state(state_file, dry):
        return run_once(dry, input_file, state_file, floor)

def run_once(dry, input_file, state_file, floor):
    try:
        with open(state_file) as f:
            state = json.load(f)
    except FileNotFoundError:
        state = {"open": {}}
    # Corrupt/unreadable state is an error. Resetting it would discard the
    # only durable event identities and recreate the original lost-alert bug.
    if (not isinstance(state, dict) or not isinstance(state.get('open'), dict)
            or not isinstance(state.get('pending', []), list) or not isinstance(state.get('unresponsive', {}), dict)):
        raise ValueError('invalid saved SSD state; retain it for recovery')
    paths = read_paths(input_file)
    observed_at = datetime.now(timezone.utc)
    now = observed_at.isoformat()
    # The first observation of each unanswered probe is kept until the probe answers again.
    unresponsive = {name: since for name, since in state.get('unresponsive', {}).items()
                    if is_unresponsive(paths.get('volumes', {}).get(name))}
    for name, v in (paths.get('volumes') or {}).items():
        if is_unresponsive(v):
            unresponsive.setdefault(name, now)
    current = conditions(paths, floor, unresponsive, observed_at)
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
    for key in [k for k in opened if k not in current and is_cleared(k, paths, floor)]:
        ep = opened[key]
        started = datetime.fromisoformat(ep['since'].replace('Z', '+00:00'))
        if started.tzinfo is None:
            raise ValueError('saved SSD episode start has no timezone; retain it for recovery')
        # A backwards wall-clock correction does not prove an orderable
        # recovery. Keep this episode open until a later observation can end
        # it; persisting an invalid recovery would poison the FIFO forever.
        # Other valid volume events can still be delivered by this invocation.
        if observed_at < started:
            print(f"{now} ssd-watch: recovery deferred for {key}; observation precedes episode {ep['since']}")
            continue
        opened.pop(key)
        pending.append([ep["alertname"], f"{key}:{ep['since']}:resolved", "resolved",
                        "critical" if ep["alertname"] == "SsdVolumeUnusable" else "warning",
                        {"condition": key, "since": ep["since"], "cleared_at": now}])
    if not dry:
        save_state(state_file, opened, pending, now, unresponsive)
    while pending:
        ev = pending[0]
        sql = sql_for(*ev)
        if dry:
            print("DRY-RUN would send:", sql)
        else:
            print("sent:", ev[0], ev[2], ev[1], send(sql)[:120])
        pending.pop(0)
        if not dry:
            save_state(state_file, opened, pending, now, unresponsive)
    work = paths['volumes'].get('ssd2_work', {})
    free = work.get('freeBytes')
    capacity_unknown = (work.get('usable') is True and
        (not isinstance(free, (int, float)) or isinstance(free, bool) or not math.isfinite(free) or free < 0))
    print(f"{now} ssd-watch: {len(opened)} condition(s) firing or unverified: {', '.join(sorted(opened)) or 'none'}" +
          ('; SSD2 capacity unknown' if capacity_unknown else '') +
          (('; probe unanswered: ' + ', '.join(f"{n} since {t}" for n, t in sorted(unresponsive.items()))) if unresponsive else ''))
    return 1 if opened else 2 if capacity_unknown or unresponsive else 0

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
