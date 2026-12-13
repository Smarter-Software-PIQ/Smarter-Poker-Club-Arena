#!/usr/bin/env bash
# ca-backup-firewall.ufw.sh - reviewed UFW activation and loopback-bind check
# for ca-backup / club-arena-engine-standby-cx53 (49.13.232.218; replaces retired 5.161.236.0).
#
# Live audit (2026-12-12) found UFW inactive, fail2ban absent, and standby
# Supabase/Postgres ports 54321 and 54322 published on 0.0.0.0 / [::].
# Defaults to --dry-run unless --apply is passed explicitly.
set -euo pipefail

MODE="dry-run"
if [ "${1:-}" = "--apply" ]; then
  MODE="apply"
elif [ "${1:-}" != "" ] && [ "${1:-}" != "--dry-run" ]; then
  echo "usage: $0 [--dry-run | --apply]" >&2
  exit 2
fi

run() {
  if [ "$MODE" = "dry-run" ]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

# Standby services must bind loopback only:
#   - 127.0.0.1:18080 (standby engine)
#   - 127.0.0.1:54321 (standby Supabase gateway)
#   - 127.0.0.1:54322 (standby Postgres)
check_loopback_binds() {
  if command -v ss >/dev/null 2>&1; then
    if ss -tln 2>/dev/null | grep -E '(0\.0\.0\.0|\*|\[::\]):(54321|54322|18080)\b' >/dev/null; then
      echo "WARN: standby port (54321/54322/18080) is bound on a wildcard interface; rebind containers to 127.0.0.1:<port>:<port>." >&2
    fi
  fi
}

check_loopback_binds

# Ingress: SSH only (standby serves no public HTTP/HTTPS traffic).
run ufw default deny incoming
run ufw default deny routed
run ufw allow 22/tcp comment "OpenSSH"

# Outbound egress allowlist for standby certification & image pulls.
run ufw default deny outgoing
run ufw allow out 53/udp comment "DNS UDP"
run ufw allow out 53/tcp comment "DNS TCP"
run ufw allow out 123/udp comment "NTP time sync"
run ufw allow out 80/tcp comment "APT security updates"
run ufw allow out 443/tcp comment "GHCR / GitHub / Supabase HTTPS"
run ufw allow out 5432/tcp comment "Supabase Postgres backup restore"
run ufw allow out 6543/tcp comment "Supabase pooler"
run ufw allow out on lo comment "Loopback egress"

run ufw --force enable
run ufw status verbose
