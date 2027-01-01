#!/bin/zsh
# Every 5 minutes under launchd (com.smarter-poker.ops-heartbeat): reports this
# Mac's health to smarter_private.record_host_heartbeat('ops-mac-studio', ...).
# A silence over 15 minutes raises a critical Production Alert.
#
# EVERY INSTALL-QUEUE ALERT CLEARS ON ITS OWN CONDITION (2026-11-24): the queue
# raised InstallQueueServiceDown and InstallQueueJobFailed and nothing ever
# resolved them. This heartbeat now measures both conditions each run and
# resolves through public.fn_resolve_operational_alerts:
#   - queue-down:ops-mac-studio:*  when the install-queue process is running;
#   - failed:<job>                 when the job's migration version is recorded in
#                                  supabase_migrations.schema_migrations (installed
#                                  since), or the job ended because its PR closed
#                                  without merge (nothing left to install).
Q=~/.smarter-poker/install-queue; O=~/.smarter-poker/ops
# Keep the existing LaunchAgent invocation finite even if its database helper,
# queue lookup or cleanup stalls. The child still executes this maintained job.
if [ "${1:-}" != '--within-heartbeat-deadline' ]; then
  exec python3 -B "$O/heartbeat_snapshot.py" --run-job "$0"
fi
# A missing or broken disk_report.py must never silence the heartbeat.
# Bound each optional probe in a child process, including a blocked filesystem
# syscall. Unknown disk/process evidence stays unknown, never a healthy value.
J=$(python3 -B "$O/heartbeat_snapshot.py") || J='{"disks":{"error":"heartbeat snapshot failed"}}'
L=~/.smarter-poker/logs/heartbeat.log
[ -f $L ] && [ $(stat -f %z $L) -gt 5242880 ] && mv -f $L $L.1
echo "SELECT smarter_private.record_host_heartbeat('ops-mac-studio', :'d'::jsonb);" | $O/db.sh -v "d=$J" -f - >> $L 2>&1
rc=$?
echo "$(date -u +%FT%TZ) rc=$rc $J" >> $L
# Memory pressure (2026-12-11): one HostMemoryPressure episode per warn or
# critical level, ended on the original row when the level is normal again.
# Bounded per send and never able to fail this heartbeat (heartbeat_snapshot.py).
python3 -B "$O/heartbeat_snapshot.py" --memory-alerts "$J" >> $L 2>&1 || true
# A drive that is not mounted has no free_pct (disk_report.py), so the
# database's under-5% check cannot see it; say so here. problem_key keeps one
# open row per volume until it is mounted again (20261225162754).
for V in $(print -r -- "$J" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("disks",{}); print(" ".join(k for k,v in d.items() if isinstance(v,dict) and v.get("mounted") is False))'); do
  P="volume-not-mounted:ops-mac-studio:$V"
  echo "SELECT public.fn_record_operational_alert('host-heartbeat', :'k', 'HostVolumeNotMounted', 'firing', 'warning', jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','problem_key',:'p','host','ops-mac-studio','volume',:'v'));" | $O/db.sh -v "k=$P:open" -v "p=$P" -v "v=$V" -f - >> $L 2>&1
done
for V in $(print -r -- "$J" | python3 -c 'import json,sys; d=json.load(sys.stdin).get("disks",{}); print(" ".join(k for k,v in d.items() if isinstance(v,dict) and v.get("mounted") is True))'); do
  VP="volume-not-mounted:ops-mac-studio:$V:"
  echo "UPDATE public.operational_alert_events SET status = 'resolved', payload = payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'volume mounted at heartbeat') WHERE source = 'host-heartbeat' AND alertname = 'HostVolumeNotMounted' AND status = 'firing' AND left(event_key, length(:'p')) = :'p';" | $O/db.sh -v "p=$VP" -f - >> $L 2>&1
done
# The install queue must always be running; launchd restarts it, and if it is
# down at a heartbeat anyway, restart it and keep one alert open until it runs.
if ! pgrep -f 'ops/install-queue.sh' >/dev/null; then
  launchctl print gui/$(id -u)/com.smarter-poker.install-queue >/dev/null 2>&1 || launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.smarter-poker.install-queue.plist >> $L 2>&1
  launchctl kickstart gui/$(id -u)/com.smarter-poker.install-queue >> $L 2>&1
  K="queue-down:ops-mac-studio"
  echo "SELECT public.fn_record_operational_alert('install-queue', :'k', 'InstallQueueServiceDown', 'firing', 'critical', jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','problem_key',:'p','host','ops-mac-studio','action','kickstarted by heartbeat'));" | $O/db.sh -v "k=$K:open" -v "p=$K" -f - >> $L 2>&1
fi
if pgrep -f 'ops/install-queue.sh' >/dev/null; then
  echo "SELECT public.fn_resolve_operational_alerts('install-queue', 'queue-down:ops-mac-studio:', 'install queue process running at heartbeat');" | $O/db.sh -f - >> $L 2>&1
fi
F=$(python3 - "$Q/failed" <<'PY'
import glob, json, os, sys
out=[]
for p in sorted(glob.glob(os.path.join(sys.argv[1], '*.job')))[-200:]:
    f={}
    for line in open(p, errors='replace'):
        k, _, v = line.rstrip('\n').partition('=')
        f.setdefault(k, v)
    out.append({"key": "failed:" + os.path.basename(p), "version": f.get("FILE", "")[:14],
                "closed": f.get("RESULT", "").startswith("PR closed without merge")})
print(json.dumps(out))
PY
)
echo "SELECT count(public.fn_resolve_operational_alerts('install-queue', j->>'key',
  CASE WHEN (j->>'closed')::boolean THEN 'PR closed without merge; nothing left to install'
       ELSE 'migration '||(j->>'version')||' is recorded as installed' END))
  FROM jsonb_array_elements(:'f'::jsonb) j
 WHERE (j->>'closed')::boolean
    OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m WHERE m.version = j->>'version');" | $O/db.sh -v "f=$F" -f - >> $L 2>&1
# THE AGENTS' CREDENTIALS ARE STILL ACCEPTED (2026-12-11). On 2026-12-10 the
# primary .env's SUPABASE_SERVICE_ROLE_KEY was refused by Supabase (401
# "Unregistered API key") and nothing noticed until an agent's production test
# failed on it. Once per Chicago day env_credentials.py asks Supabase whether
# each key is accepted (no value is ever printed). A rejected or missing key
# raises HostEnvCredentialRejected, one open row per variable while it lasts
# (problem_key, 20261225162754); an accepted
# one resolves every earlier row for that variable; "unknown" (network, 5xx)
# does neither.
CD=$(TZ=America/Chicago date +%Y%m%d); CM="$O/work/env-credentials-$CD.done"
if [ ! -f "$CM" ] && [ -f "$O/env_credentials.py" ]; then
  C=$(python3 -B "$O/env_credentials.py" 2>/dev/null) || C=''
  if [ -n "$C" ]; then
    print -r -- "$C" | python3 -c 'import json,sys
d=json.load(sys.stdin)
for name, v in d.get("checks", {}).items():
    print(name, v.get("verdict"), v.get("status") or "")' | while read -r CN CV CS; do
      CK="env-credential-rejected:ops-mac-studio:$CN"
      case "$CV" in
        rejected|missing)
          echo "SELECT public.fn_record_operational_alert('host-heartbeat', :'k', 'HostEnvCredentialRejected', 'firing', 'warning', jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','problem_key',:'p','host','ops-mac-studio','variable',:'n','verdict',:'v','http_status',:'s','file','~/Documents/club-arena/.env','action','replace the value from the Supabase dashboard (Project Settings, API keys); never paste it into chat'));" | $O/db.sh -v "k=$CK:open" -v "p=$CK" -v "n=$CN" -v "v=$CV" -v "s=$CS" -f - >> $L 2>&1 ;;
        accepted)
          # fn_resolve_operational_alerts accepts only its own two sources, so
          # end exactly this check's firing rows for this variable.
          echo "UPDATE public.operational_alert_events SET status = 'resolved', payload = payload || jsonb_build_object('resolved_at', clock_timestamp(), 'resolution', 'credential accepted by Supabase at heartbeat') WHERE source = 'host-heartbeat' AND alertname = 'HostEnvCredentialRejected' AND status = 'firing' AND left(event_key, length(:'p')) = :'p';" | $O/db.sh -v "p=$CK:" -f - >> $L 2>&1 ;;
      esac
    done
    touch "$CM"
  fi
fi
# THE LEAD WATCHER (2026-12-31). Its watchdog told the owner about a fault and
# recorded nothing. Measured here from its own files every heartbeat; one open
# row, closed when it works again. Can never fail this heartbeat.
if [ -f "$O/lead_watcher_watch.py" ]; then
  python3 -B "$O/lead_watcher_watch.py" --record >> $L 2>&1 || true
fi
# EVERY OTHER CREDENTIAL, AND WHO CAN READ THE FILES (2026-12-25). Once per
# Chicago day: each provider is asked whether it still accepts the .env's
# credential, 14 days ahead where it says when it ends, and no .env file may be
# readable by the Mac's other accounts. It keeps its own marker and its own
# alerts (credential_watch.py), and can never fail this heartbeat.
if [ -f "$O/credential_watch.py" ]; then
  python3 -B "$O/credential_watch.py" --record >> $L 2>&1 || true
fi
# DATABASE INFRASTRUCTURE SAMPLE (cost review 2026-12-10): CPU, memory, swap,
# disk operations and space, connections and realtime from the project's
# metrics endpoint, plus (at most hourly) the Management API's compute tier,
# provisioned disk and request counts. Stored by
# smarter_private.record_infra_metrics_sample for the daily digest's Cost
# Watch. Last, so it can never delay or silence the heartbeat above; a failed
# read is stored as prom_error / mgmt_error inside the sample.
M=$(python3 -B $O/infra_metrics.py 2>/dev/null)
if [ -n "$M" ]; then
  echo "SELECT smarter_private.record_infra_metrics_sample(:'m'::jsonb);" | $O/db.sh -v "m=$M" -f - >> $L 2>&1
fi
