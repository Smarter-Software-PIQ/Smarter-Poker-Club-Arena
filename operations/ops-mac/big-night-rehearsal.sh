#!/bin/zsh
# BIG-NIGHT REHEARSAL, once a day (2026-12-25). Every 20 minutes outside 6 PM to midnight Chicago this asks the Backup host
# to play a Nightly 35K sized event (big_night_rehearsal.py, which runs there and speaks only to the Backup's own copy),
# until one run of the day is measured. The host refuses while a certification needs it, so most asks are a quick "no".
# It measures; it judges nothing, blocks no release and starts none.
#   ~/.smarter-poker/ops/big-night-rehearsal.sh          the scheduled ask
#   ~/.smarter-poker/ops/big-night-rehearsal.sh --now    ask now, whatever the hour and even if today is measured
# Results: ~/.smarter-poker/logs/big-night-rehearsal.jsonl, one line a run.
set -u
O=${0:A:h}
OUT=~/.smarter-poker/logs/big-night-rehearsal.jsonl
LOCK=~/.smarter-poker/big-night-rehearsal.lock
export TZ=America/Chicago
hour=$(date +%H); today=$(date +%Y-%m-%d)
if [ "${1:-}" != --now ]; then
  [ "$hour" -lt 18 ] || exit 0
  [ -f $OUT ] && grep "\"day\": \"$today\"" $OUT | grep -q '"outcome": "measured"' && exit 0
fi
# One at a time. A lock older than two hours is a run that died.
if ! mkdir $LOCK 2>/dev/null; then
  [ -n "$(find $LOCK -maxdepth 0 -mmin +120 2>/dev/null)" ] || exit 0
fi
trap 'rmdir $LOCK 2>/dev/null' EXIT
line=$(ssh -o ServerAliveInterval=30 ca-backup 'python3 -I -' < $O/big_night_rehearsal.py 2>>${OUT:r}.err.log | tail -1)
case $line in
  '{'*) ;;
  *) line='{"kind": "big_night_rehearsal", "outcome": "no_answer"}' ;;
esac
# "Not now" is not a result: only a run that played, or broke, is kept.
case $line in *'"outcome": "not_run"'*) print -r -- "$line"; exit 0 ;; esac
print -r -- "{\"day\": \"$today\", ${line#\{}" | tee -a $OUT
