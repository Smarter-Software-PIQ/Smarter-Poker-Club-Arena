#!/usr/bin/env bash
# Authorized offline disaster-recovery backup only. This is not a release,
# deploy, watcher, scheduler, or alternate runtime credential path. It cannot
# discover credentials from a repository or workstation env file and it has no
# default SSH host or key. See docs/dr/RESTORE-RUNBOOK.md.
set -euo pipefail
umask 077

if [ "${1:-}" != "--authorized-offline-backup" ]; then
  echo "refusing: this sealed DR operation requires --authorized-offline-backup" >&2
  exit 2
fi

: "${DR_ENGINE_HOST:?set DR_ENGINE_HOST from the authorized DR record}"
: "${DR_ENGINE_SSH_KEY_FILE:?set DR_ENGINE_SSH_KEY_FILE to the authorized DR key path}"
: "${DR_ENGINE_HOST_KEY:?set DR_ENGINE_HOST_KEY to the pinned known_hosts line}"

if [[ ! "$DR_ENGINE_HOST" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "refusing: DR_ENGINE_HOST contains disallowed characters" >&2
  exit 2
fi

if [ ! -f "$DR_ENGINE_SSH_KEY_FILE" ] || [ -L "$DR_ENGINE_SSH_KEY_FILE" ] || [ ! -s "$DR_ENGINE_SSH_KEY_FILE" ]; then
  echo "refusing: DR_ENGINE_SSH_KEY_FILE must be a non-empty regular file" >&2
  exit 2
fi

BACKUP_DIR="${DR_BACKUP_DIR:-$HOME/Documents/club-arena/.dr-backups}"
if [ -L "$BACKUP_DIR" ]; then
  echo "refusing: DR backup directory must not be a symlink" >&2
  exit 2
fi
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

PASS=$(security find-generic-password -a smarter-poker -s dr-engine-env-pass -w 2>/dev/null || true)
if [ -z "$PASS" ]; then
  echo "refusing: the authorized DR passphrase is absent from the login keychain" >&2
  exit 2
fi

DR_TMP_DIR=$(mktemp -d)
chmod 700 "$DR_TMP_DIR"
STAGED_ENC=""
STAGED_STAMP=""
CHILD_PID=""
cleanup() {
  if [ -n "$CHILD_PID" ]; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
    CHILD_PID=""
  fi
  rm -rf -- "$DR_TMP_DIR"
  [ -n "$STAGED_ENC" ] && rm -f -- "$STAGED_ENC"
  [ -n "$STAGED_STAMP" ] && rm -f -- "$STAGED_STAMP"
  unset PASS DR_BACKUP_PASS 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

printf '%s\n' "$DR_ENGINE_HOST_KEY" > "$DR_TMP_DIR/known_hosts"
chmod 600 "$DR_TMP_DIR/known_hosts"
if ! ssh-keygen -l -f "$DR_TMP_DIR/known_hosts" >/dev/null 2>&1; then
  echo "refusing: DR_ENGINE_HOST_KEY is not a valid known_hosts entry" >&2
  exit 2
fi

ssh -i "$DR_ENGINE_SSH_KEY_FILE" \
  -o BatchMode=yes \
  -o ConnectTimeout=10 \
  -o ServerAliveInterval=10 \
  -o ServerAliveCountMax=2 \
  -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$DR_TMP_DIR/known_hosts" \
  -o GlobalKnownHostsFile=/dev/null \
  -- "root@$DR_ENGINE_HOST" \
  'cat /opt/club-arena/server/.env' > "$DR_TMP_DIR/engine.env" &
CHILD_PID=$!
wait "$CHILD_PID"
CHILD_PID=""
chmod 600 "$DR_TMP_DIR/engine.env"

KEY_COUNT=$(grep -cE '^[A-Z_]+=' "$DR_TMP_DIR/engine.env" || true)
if [ "${KEY_COUNT:-0}" -lt 8 ]; then
  echo "refusing: the remote response did not satisfy the engine env contract" >&2
  exit 1
fi

# Stage ciphertext and stamp on the destination filesystem so final promotion is
# an atomic same-filesystem rename, and never expose the passphrase in argv.
STAGED_ENC=$(mktemp "$BACKUP_DIR/.engine.env.enc.XXXXXX")
STAGED_STAMP=$(mktemp "$BACKUP_DIR/.engine.env.enc.stamp.XXXXXX")
chmod 600 "$STAGED_ENC" "$STAGED_STAMP"

DR_BACKUP_PASS="$PASS" openssl enc -aes-256-cbc -pbkdf2 -salt \
  -in "$DR_TMP_DIR/engine.env" \
  -out "$STAGED_ENC" \
  -pass env:DR_BACKUP_PASS &
CHILD_PID=$!
wait "$CHILD_PID"
CHILD_PID=""

if [ ! -s "$STAGED_ENC" ]; then
  echo "refusing: encryption produced an empty artifact" >&2
  exit 1
fi

# Prove the staged ciphertext round-trips byte-for-byte before replacing any
# prior sealed backup.
DR_BACKUP_PASS="$PASS" openssl enc -d -aes-256-cbc -pbkdf2 \
  -in "$STAGED_ENC" \
  -out "$DR_TMP_DIR/engine.env.verify" \
  -pass env:DR_BACKUP_PASS &
CHILD_PID=$!
wait "$CHILD_PID"
CHILD_PID=""

if ! cmp -s "$DR_TMP_DIR/engine.env" "$DR_TMP_DIR/engine.env.verify"; then
  echo "refusing: round-trip verification of encrypted DR backup failed" >&2
  exit 1
fi

date -u +"%Y-%m-%dT%H:%M:%SZ" > "$STAGED_STAMP"
chmod 600 "$STAGED_ENC" "$STAGED_STAMP"
mv -f -- "$STAGED_ENC" "$BACKUP_DIR/engine.env.enc"
STAGED_ENC=""
mv -f -- "$STAGED_STAMP" "$BACKUP_DIR/engine.env.enc.stamp"
STAGED_STAMP=""
echo "sealed engine DR backup refreshed and stamped; no credential values were printed"
