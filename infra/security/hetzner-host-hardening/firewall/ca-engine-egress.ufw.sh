#!/usr/bin/env bash
# ca-engine-egress.ufw.sh — reviewed UFW ingress + outbound egress hardening
# and loopback-only bind check for ca-engine (5.161.252.33).
#
# Defaults to --dry-run unless --apply is passed explicitly. Never run --apply
# outside a coordinated maintenance window.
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

# Verify that Docker does not publish engine port 8080 on 0.0.0.0 / [::]
# (Docker bypasses UFW input rules unless containers bind 127.0.0.1:8080:8080).
check_loopback_binds() {
  if command -v ss >/dev/null 2>&1; then
    if ss -tln 2>/dev/null | grep -E '(0\.0\.0\.0|\*|\[::\]):8080\b' >/dev/null; then
      echo "WARN: port 8080 is bound on a wildcard interface; bind container to 127.0.0.1:8080:8080 before enabling strict egress." >&2
    fi
  fi
}

check_loopback_binds

# Ingress: SSH + Caddy HTTP/HTTPS + Prometheus scrape from local Docker bridges only.
run ufw default deny incoming
run ufw default deny routed
run ufw allow 22/tcp comment "OpenSSH"
run ufw allow 80/tcp comment "Caddy HTTP ACME/redirect"
run ufw allow 443/tcp comment "Caddy HTTPS"
run ufw allow from 172.18.0.0/16 to any port 9100 proto tcp comment "prometheus -> node_exporter"
run ufw allow from 172.19.0.0/16 to any port 9100 proto tcp comment "prometheus -> node_exporter"

# Outbound egress allowlist (apply only after confirming all required destinations):
#   - DNS (53/udp, 53/tcp), NTP (123/udp)
#   - HTTPS (443/tcp) for Supabase REST/Realtime, GitHub/GHCR, Let's Encrypt ACME, Resend/Alertmanager
#   - PostgreSQL direct/pooler (5432/tcp, 6543/tcp) for Supabase Postgres
#   - HTTP (80/tcp) for apt security updates & ACME HTTP-01
run ufw default deny outgoing
run ufw allow out 53/udp comment "DNS UDP"
run ufw allow out 53/tcp comment "DNS TCP"
run ufw allow out 123/udp comment "NTP time sync"
run ufw allow out 80/tcp comment "APT security updates / ACME"
run ufw allow out 443/tcp comment "Supabase / GHCR / ACME / alerts HTTPS"
run ufw allow out 5432/tcp comment "Supabase Postgres direct"
run ufw allow out 6543/tcp comment "Supabase PgBouncer pooler"
run ufw allow out on lo comment "Loopback egress"

run ufw --force enable
run ufw status verbose
