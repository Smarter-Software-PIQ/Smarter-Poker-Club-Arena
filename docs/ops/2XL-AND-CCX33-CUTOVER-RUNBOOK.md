# 2XL Database Compute and CCX33 Engine Host Cutover Runbook

## Purpose and Scope

This runbook covers the guarded `04:00-04:05 America/Chicago` maintenance-window procedures for right-sizing the two largest fixed monthly infrastructure bills in Club Arena, followed by the staged post-2XL IOPS, B-tree bloat reclaim, disk shrink, and optional `XL` evaluation sequence:

| Change                              | Current Tier                     | Target Tier                      |  Monthly Savings | Execution Window                | Status                                                           |
| ----------------------------------- | -------------------------------- | -------------------------------- | ---------------: | ------------------------------- | ---------------------------------------------------------------- |
| Hetzner `club-arena-engine` host    | `ccx43` (`$329.49/mo`)           | `ccx33` (`$165.99/mo`)           |    `-$163.50/mo` | `04:00-04:05 America/Chicago`   | Completed live `2026-12-13` (server `180334729`, `5.161.252.33`) |
| Supabase Postgres compute           | `ci_4xlarge` / `4XL` (`$964/mo`) | `ci_2xlarge` / `2XL` (`$410/mo`) |    `-$554.00/mo` | `04:00-04:05 America/Chicago`   | Completed live `2026-12-13`                                      |
| Supabase disk IOPS (post-2XL)       | `6,000 IOPS`                     | `3,000 IOPS`                     |     `-$72.00/mo` | Online after 24h-7d `2XL` proof | Pending 24h-7d `2XL` soak                                        |
| Supabase disk throughput (post-2XL) | `300 MB/s`                       | `125 MB/s`                       |     `-$16.63/mo` | Online after 24h-7d `2XL` proof | Pending 24h-7d `2XL` soak                                        |
| B-tree bloat reclaim + disk shrink  | `2,454 GB` provisioned           | Right-sized after PG `17.12`     | Volume-dependent | Off-peak `:05..:47` UTC         | Reclaim active (52 allowlisted indexes); shrink post-17.12       |

Do not execute both host/compute resizes inside the same five-minute maintenance break. Run each cutover in its own `04:00-04:05 America/Chicago` maintenance window (after the `03:58` last-hand notice) so rollback and verification remain isolated and unambiguous. Follow `docs/ENGINE-RELEASE-RUNBOOK.md` for all engine custody, freeze, thaw, and rollback safeguards, and `docs/ops/host-hardening-2026-12-11.md` for host firewall and SSH baselines.

Always reach production hosts from the Ops Mac using the fail-closed aliases `ssh ca-engine` and `ssh ca-backup`. Never connect with raw IP addresses or non-batch SSH flags (a failed login triggers fail2ban for 24h).

---

## Part 1: Hetzner `club-arena-engine` Resize (`ccx43` -> `ccx33`, `-$163.50/mo`)

**Status:** Completed live `2026-12-13` on `ccx33` server `180334729` serving Primary IP `5.161.252.33` (`$165.99/mo`). Procedure retained below as canonical reference.

### Preconditions (Verify Before `03:50 America/Chicago`)

1. Run `node scripts/ops/cutover-status.mjs` and confirm:
   - `liveness=ok`, `role=leader`, `stalledTableCount=0`, `f06StuckTables=0`, `settlementStatus=ok`.
   - No `.github/workflows/stage-engine-release.yml`, `.github/workflows/auto-deploy-hetzner.yml`, `.github/workflows/backup-engine.yml`, or `.github/workflows/apply-merged-migration.yml` run is `in_progress`.
   - Confirm a fresh Backup-certified engine artifact exists for the serving `releaseSha` (see `docs/ENGINE-RELEASE-RUNBOOK.md`).
2. Verify root filesystem headroom against the `ccx33` `240 GB` NVMe disk ceiling (`184 GB < 240 GB` live baseline):

   ```bash
   ssh ca-engine 'df -BG / && du -sh /var/lib/docker /root/* 2>/dev/null | sort -hr | head -n 15'
   ```

   - Optional pre-cutover cleanup for extra headroom: archive historical `hvh-preserve-*` directories from `ca-engine` onto `/Volumes/SmarterArchives` on the Ops Mac using `rsync -a ca-engine:/path/to/hvh-preserve-* /Volumes/SmarterArchives/agent-evidence/` and verify checksums before removing archived copies from `ca-engine`.

3. Confirm Docker and the `club-arena-engine` container restart policy are enabled across reboot (matching `docs/ops/4am-kernel-reboot-runbook.md`):
   ```bash
   ssh ca-engine 'systemctl is-enabled docker && docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" club-arena-engine'
   ```
4. Confirm Hetzner Cloud Primary IP (`5.161.252.33`) and cloud firewall `engine-public` (TCP 22, 80, 443, ICMP; see `docs/ops/host-hardening-2026-12-11.md`) assignments in Hetzner Cloud before starting.

### Execution Procedure (`04:00-04:05 America/Chicago`)

Choose Path A (compute-only resize keeping existing disk size) or Path B (Primary IP swap onto a pre-provisioned `ccx33` with a fresh `240 GB` NVMe volume; required if downsizing the root disk itself because Hetzner `change_type` cannot shrink an already-expanded `360 GB` disk):

- **Path A (In-Place `change_type` keeping disk size):**
  1. Wait for the `03:58` last-hand notice and confirmed `04:00 America/Chicago` maintenance freeze (zero active mid-air hands; no competing engine release).
  2. Stop the engine container cleanly and power down:
     ```bash
     ssh ca-engine 'docker stop --time 30 club-arena-engine && sync && systemctl poweroff'
     ```
  3. In Hetzner Cloud Console or API, call `change_type` on `engine-01` to `ccx33` with `upgrade_disk: false` (keeps the existing disk untouched while switching compute to `ccx33`, `$165.99/mo`).
  4. Power on `engine-01` and wait 60 to 120 seconds for Docker and `club-arena-engine` to boot.

- **Path B (Primary IP Swap to Pre-Provisioned `ccx33` Using Backup-Certified Engine):**
  1. Before `03:50 America/Chicago`, provision the replacement `ccx33` (`240 GB` NVMe; verify used payload `184 GB < 240 GB`) with identical Ubuntu 24.04 hardening (`docs/ops/host-hardening-2026-12-11.md`), Caddy, Prometheus/Grafana/node_exporter, Docker, and the Backup-certified engine image for the exact serving `releaseSha`. Keep `club-arena-engine` stopped on the new host until the swap.
  2. At `04:00 America/Chicago` (after `03:58` last-hand drain and freeze), stop `club-arena-engine` cleanly on the old `ccx43`:
     ```bash
     ssh ca-engine 'docker stop --time 30 club-arena-engine && sync'
     ```
  3. Reassign the Hetzner Primary IP (`5.161.252.33`) and `engine-public` firewall to the `ccx33` server, then start `club-arena-engine` on the `ccx33` host.

### Post-Cutover Verification and Rollback

1. Verify `https://engine.smarter.poker/health` returns HTTP 200 with:
   - Exact expected `releaseSha` (unchanged from pre-cutover seal).
   - `liveness == "ok"`, `leadership.role == "leader"`, `leadership.errors == 0`.
   - `maintenance.phase == "idle"`, `stalledTableCount == 0`, `wholeFleetStalled == false`, `settlementStatus == "ok"`.
2. Confirm resized hardware and services on `ca-engine`:
   ```bash
   ssh ca-engine 'nproc && free -h && df -h / && systemctl is-active caddy fail2ban docker'
   ```
3. Run `node scripts/ops/cutover-status.mjs` and confirm all checks green.
4. **Rollback:** If `/health` fails to certify inside the maintenance window, immediately revert via `change_type` back to `ccx43` (Path A) or reassign Primary IP `5.161.252.33` back to the untouched `ccx43` host and start `club-arena-engine` (Path B).

---

## Part 2: Supabase Compute Right-Size (`4XL` -> `2XL`, `-$554.00/mo`)

**Status:** Completed live `2026-12-13` (`ci_4xlarge` -> `ci_2xlarge`, `$410/mo`). Procedure retained below as canonical reference.

### Why `4XL -> 2XL` MUST Happen Before Lowering Disk IOPS (`6,000 -> 3,000`)

Halving Postgres host RAM from `ci_4xlarge` (`64 GB`) to `ci_2xlarge` (`32 GB`) reduces both `shared_buffers` and Linux OS page cache. Immediately after the resize, cold-cache reads can temporarily increase physical disk read IOPS until working-set pages warm back into RAM. Keeping disk IOPS at `6,000` during and for 24h-7d after the `4XL -> 2XL` cutover absorbs any cache-miss read spike safely. Lowering IOPS from `6,000 -> 3,000` before `2XL` stabilizes risks saturating I/O wait right when RAM is halved.

### Preconditions (Verify Before `03:50 America/Chicago`)

1. Confirm PostgREST `db_pool=40` is already live on production so pooled connection overhead remains comfortably below the `2XL` connection ceiling.
2. Run the read-only 2XL headroom check using `scripts/ops/db-2xl-headroom-delta.mjs`:
   ```bash
   node scripts/ops/db-2xl-headroom-delta.mjs --sql --days 14
   node scripts/ops/db-2xl-headroom-delta.mjs --from-json <exported-rows.json>
   ```
   Confirm `readyFor2xlCompute: PASS` (`mem_used_peak_pct <= 45`, `read_iops_peak <= 4800`, `connections_peak <= 90`, and swap/CPU healthy). Also verify the `2XL Compute Gate` card in `src/pages/AdminDashboardPage.tsx` (`PlatformHeadroomCard`) shows `Ready For 2XL`.
3. Confirm no database-heavy workflow is running:
   - `.github/workflows/apply-merged-migration.yml`
   - `.github/workflows/backup-engine.yml`
   - `.github/workflows/horse-cold-archive.yml`
   - `.github/workflows/horse-adaptive-retention-drain.yml`
   - `.github/workflows/reindex-concurrently-bloat.yml`
4. Run `node scripts/ops/cutover-status.mjs` and confirm healthy serving state and zero active release cutover.

### Execution Procedure (`04:00-04:05 America/Chicago`)

1. Wait for the `03:58` last-hand notice and the `04:00 America/Chicago` maintenance freeze boundary (`public.fn_platform_frozen() = true` with active cash and tournament hands settled at hand boundaries).
2. Initiate the Supabase compute change from `ci_4xlarge` (`4XL`, `$964/mo`) to `ci_2xlarge` (`2XL`, `$410/mo`) in Supabase Project Settings / Management API. Leave disk size (`2,454 GB`), provisioned IOPS (`6,000`), and throughput (`300 MB/s`) unchanged during this step.
3. Wait for the brief Supabase Postgres restart (~1-2 minutes) to complete while the maintenance break holds new hand starts.
4. **Tournament and Engine Re-Adoption:** Because all active hands finished and settled before the `04:00 America/Chicago` freeze, no hand settlement is mid-flight during the Postgres restart. Once Postgres returns on `ci_2xlarge` and the maintenance break thaws, `club-arena-engine` automatically reconnects its pooled sessions, renews leadership, and re-adopts running cash tables and paused tournaments from durable database state cleanly without orphaned hands or chip drift.

### Post-Cutover Verification and Rollback

1. Verify `https://engine.smarter.poker/health` returns HTTP 200 with `liveness == "ok"`, `leadership.role == "leader"`, `maintenance.phase == "idle"`, `stalledTableCount == 0`, `wholeFleetStalled == false`, and `settlementStatus == "ok"`.
2. Confirm `smarter_private.infra_metric_samples` records `compute.id = 'ci_2xlarge'` (`32 GB` RAM), stable `db_connections`, near-zero `swap_used_peak_mb`, and `oom_kills = 0`.
3. Run `node scripts/ops/cutover-status.mjs` and confirm zero settlement or stall errors.
4. **Rollback:** If `mem_used_peak_pct`, swap growth, connection pressure, or query latency regresses unexpectedly, resize compute back to `ci_4xlarge` during the next safe maintenance window.

---

## Part 3: Post-2XL Staged Cost Reductions

Execute these stages strictly in order after `ci_2xlarge` (`2XL`) is live:

### Stage 1: 24h to 7d Post-2XL Headroom Verification

Collect at least 24 hours (and up to 7 days for full weekly peak coverage) of `smarter_private.infra_metric_days` data on `2XL`, then run `scripts/ops/db-2xl-headroom-delta.mjs` with `--split-date` set to the `2XL` cutover date:

```bash
node scripts/ops/db-2xl-headroom-delta.mjs --sql --split-date YYYY-MM-DD --days 14
node scripts/ops/db-2xl-headroom-delta.mjs --from-json <exported-rows.json> --split-date YYYY-MM-DD
```

Verify `mem_used_peak_pct`, `read_iops_peak`, `connections_peak`, `swap_used_peak_mb`, `fs_avail_gb_min`, and `cpu_busy_peak_pct` stay within safe limits.

### Stage 2: Disk IOPS and Throughput Reduction (`-$88.63/mo` combined)

**Stage 2 Is Refused For 2XL (2026-12-17).** The disk was lowered to `4,000 IOPS` / `150 MiB/s` on the same morning as the compute change (2026-12-13), skipping Stage 1. Post-2XL `read_iops_peak` was `4,080` to `4,433` and read throughput sat at the `150 MiB/s` ceiling in 13 of 24 hours on 2026-12-16; average `cpu_iowait` went `3.6% -> 18.6%`. Full-table scans that page cache used to absorb filled the disk and hand commits and seat writes waited behind them: the owner page "Unintended Delay Between Hands" on 2026-12-16 and 2026-12-17. The disk was restored to `6,000 IOPS` / `300 MiB/s` on 2026-12-17 (10:58 Chicago). On `2XL` compute (`32 GB`) the floor is `6,000 IOPS` and `300 MiB/s`. Lowering either again requires `scripts/ops/db-2xl-headroom-delta.mjs` to pass its live gate (`read_iops_peak <= 0.8 x iops_provisioned` of the target) over seven consecutive days first. See `docs/changelog/2026-12-17-the-certification-cleanup-stops-reading-hand-history.md`.

Only after Stage 1 proves post-2XL `rw_iops_peak` and `read_iops_peak` remain comfortably below `3,000`:

1. Lower Supabase provisioned disk IOPS from `6,000` -> `3,000` (`-$72.00/mo`).
2. Lower Supabase provisioned disk throughput from `300 MB/s` -> `125 MB/s` (`-$16.63/mo`).
3. Monitor `cpu_iowait_avg_pct`, `read_iops_peak`, and `write_iops_peak` in `smarter_private.infra_metric_samples` for 24h.

### Stage 3: Zero-Lock B-Tree Index Bloat Reclaim

Use the owner-dispatched `.github/workflows/reindex-concurrently-bloat.yml` workflow (backed by `scripts/ci/reindex-concurrently-bloat.mjs` and `scripts/ci/reindex-concurrently-bloat-lib.mjs`, verified by `tests/phase14-reindex-workflow-and-cutover-runbook.law.test.ts`):

1. **Measure baseline (read-only):** Dispatch `.github/workflows/reindex-concurrently-bloat.yml` with `mode=measure-only` and `indexes=''`. Review index sizes, `idx_scan`, `fs_avail_bytes`, freeze/backup status, and any invalid `_ccnew`/`_ccold` orphans in the job summary.
2. **Clean up orphans (if any exist):** Dispatch with `mode=cleanup-invalid-only` to remove invalid `_ccnew`/`_ccold` artifacts using `DROP INDEX CONCURRENTLY IF EXISTS`.
3. **Rebuild bloated indexes online:** Dispatch during safe off-peak UTC minutes (`:05..:47`, outside `03:30-04:15 America/Chicago`) with `mode=reindex-concurrently`, an explicit comma-separated allowlisted `indexes` list (or `batch-safe` for smallest-first processing), `max_minutes=45` (range `1..180`), and `min_free_disk_factor=2` (range `2..5`).
4. Never run full-table locking commands or non-concurrent `REINDEX` on production tables. Every rebuild runs in an autocommit session with `SET statement_timeout = 0`, `SET lock_timeout = '5s'`, and `SET maintenance_work_mem = '512MB'`, and stops automatically before `:48..:04` UTC breaks, `03:30-04:15 America/Chicago` maintenance, platform freeze, backup export, idle-in-transaction > 30s, or `< 2x` free disk headroom.

### Stage 4: Supabase Provisioned Disk Shrink (Post-PG `17.12` Unlock)

Once Stage 3 reclaims index bloat inside the `2,454 GB` volume AND once the Postgres `17.12` upgrade unlocks Supabase disk shrinking, shrink the provisioned volume from `2,454 GB` down to live footprint plus comfortable growth headroom (retaining >= 2x headroom over the largest remaining single index).

### Stage 5: Optional `XL` Compute Evaluation (`$210/mo`, additional `-$200/mo`)

Only after Stages 1 through 4 have run cleanly for at least 7 consecutive days with low peak RAM (`< 45%` of `2XL` = `< 14.4 GB` used), zero swap growth, and low CPU/IOPS/connection peaks, evaluate a future optional downgrade from `2XL` (`$410/mo`) to `XL` (`$210/mo`) using a fresh `scripts/ops/db-2xl-headroom-delta.mjs` window and a separate `04:00-04:05 America/Chicago` maintenance cutover.
