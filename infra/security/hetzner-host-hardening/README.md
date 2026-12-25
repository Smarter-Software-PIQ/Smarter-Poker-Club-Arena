# Hetzner Host Hardening Baseline (`ca-engine` and `ca-backup`)

Audited read-only on 2026-12-12 via fail-closed `ssh ca-engine` (`5.161.252.33`,
hostname `club-arena-engine`, resized to `ccx33` server `180334729` on 2026-12-13)
and `ssh ca-backup` (now Nuremberg `cx53` `club-arena-engine-standby-cx53` at
`49.13.232.218`, replacing the retired Ashburn `ccx33` `engine-standby` host
`5.161.236.0` audited below).

## Live Audit Findings (2026-12-12)

### 1. `ca-engine` (`5.161.252.33`)

- **Docker port bind bypasses UFW**: `ss -tlnp` observed `docker-proxy`
  listening on `0.0.0.0:8080` and `[::]:8080`. Because Docker inserts NAT/FORWARD
  rules ahead of UFW's `ufw-user-input` chain, publishing `8080:8080` without a
  `127.0.0.1:` bind address exposes the raw Node HTTP/WS port on the public
  interface instead of loopback-only behind Caddy (`:80` / `:443`).
  Monitoring ports (`127.0.0.1:3001`, `127.0.0.1:9090`, `127.0.0.1:9093`,
  `127.0.0.1:2019`) are already bound to loopback; `9100` (`node_exporter`) is
  restricted by UFW to the Docker bridge CIDRs (`172.18.0.0/16`, `172.19.0.0/16`).
- **Systemd unit hardening gaps**:
  - `club-arena-engine-intake-v1@.service` and `club-arena-engine-release-v1@.service`
    carry `PrivateTmp=true`, `ProtectHome=tmpfs`, `ProtectSystem=full`, and
    `NoNewPrivileges=false` (retained for controlled Docker/systemd release
    operations).
  - `caddy.service` carries `PrivateTmp=true` and `ProtectSystem=full` but lacks
    `NoNewPrivileges=true` and `ProtectHome=true`.
  - `club-arena-money-health.service`, `club-arena-verify.service`, and
    `club-arena-engine-crash-restart.service` had NO systemd sandboxing
    directives (`NoNewPrivileges`, `ProtectSystem`, `PrivateTmp`, `ProtectHome`).
- **Outbound egress firewall**: UFW default policy is `deny (incoming)`,
  `allow (outgoing)`, `deny (routed)` (`iptables OUTPUT ACCEPT`), with no
  explicit outbound egress allowlist profile.

### 2. `ca-backup` (`49.13.232.218` / `club-arena-engine-standby-cx53`; baseline audited on retired `5.161.236.0`)

- **UFW is inactive** and **`fail2ban.service` is not running** (unlike
  `ca-engine`, which runs both active UFW and `fail2ban.service`).
- **Postgres / Supabase standby ports bound on all interfaces**: `ss -tlnp`
  observed `docker-proxy` listening on `0.0.0.0:54321`, `[::]:54321`,
  `0.0.0.0:54322`, and `[::]:54322` with UFW inactive. Only the standby engine
  port (`127.0.0.1:18080`) was bound to loopback.
- **Outbound egress firewall**: `iptables OUTPUT ACCEPT` with no firewall active.

## Authoritative Hardening Artifacts

All hardening changes are encoded here in source first (never hot-edited on live
hosts):

- `systemd/caddy-hardening.conf` — drop-in for `/etc/systemd/system/caddy.service.d/hardening.conf`
- `systemd/club-arena-money-health-hardening.conf` — drop-in for `/etc/systemd/system/club-arena-money-health.service.d/hardening.conf`
- `systemd/club-arena-verify-hardening.conf` — drop-in for `/etc/systemd/system/club-arena-verify.service.d/hardening.conf`
- `systemd/club-arena-engine-crash-restart-hardening.conf` — drop-in for `/etc/systemd/system/club-arena-engine-crash-restart.service.d/hardening.conf`
- `firewall/ca-engine-egress.ufw.sh` — reviewed UFW ingress + outbound egress profile and `127.0.0.1:8080` loopback bind verifier for `ca-engine` (supports `--dry-run`)
- `firewall/ca-backup-firewall.ufw.sh` — reviewed UFW activation (deny all incoming except SSH), `fail2ban` check, and `127.0.0.1:54321`/`54322`/`18080` loopback bind verifier for `ca-backup` (supports `--dry-run`)

## Controlled Rollout Procedure

1. Preview first on the target host with `--dry-run` (no mutation).
2. For `ca-engine`, apply systemd drop-ins and container `127.0.0.1:8080:8080`
   loopback port publishing only during an approved maintenance window (never
   restarting the live engine mid-hand; see `PUBLISHING.md` and
   `docs/ENGINE-RELEASE-RUNBOOK.md`).
3. For `ca-backup`, ensure `127.0.0.1:54321:54321` and `127.0.0.1:54322:54322`
   are bound on loopback in the standby Supabase stack before enabling UFW,
   confirming SSH session survival via `ufw allow 22/tcp` before `ufw --force enable`.
4. After any rollout, verify read-only:
   - `ss -tlnp` confirms engine `127.0.0.1:8080` (not `0.0.0.0:8080`) on `ca-engine`
     and `127.0.0.1:54321` / `127.0.0.1:54322` / `127.0.0.1:18080` on `ca-backup`.
   - `systemd-analyze security <unit>` confirms drop-ins are loaded.
   - `ufw status verbose` confirms `Status: active` on both hosts.
