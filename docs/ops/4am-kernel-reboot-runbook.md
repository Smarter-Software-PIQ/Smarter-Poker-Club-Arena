# Guarded 4:00 AM CST Kernel Reboot Runbook (`engine-01`)

## Purpose

Ubuntu unattended security updates periodically install a new Linux kernel and create `/var/run/reboot-required` on `engine-01` (`5.161.252.33`). A host reboot stops the game engine briefly and must never happen outside a coordinated daily maintenance window.

## Strict Window And Preconditions

Execute this procedure **only** inside the `4:00 to 6:00 AM CST` daily maintenance window, **after** the `4:00 AM CST` engine cutover cycle has either sealed or recorded `keep-serving` (never before `4:06 AM CST`, and never after `5:45 AM CST`).

Verify every precondition before issuing a reboot:

1. Run `node scripts/ops/cutover-status.mjs` and confirm:
   - `liveness=ok`, `role=leader`, `stalledTableCount=0`, `f06StuckTables=0`, `settlementStatus=ok`.
   - No `auto-deploy-hetzner.yml` receiver is `in_progress`.
   - No `apply-merged-migration.yml` run is `in_progress`.
2. Confirm `/var/run/reboot-required` actually exists on `ca-engine`:
   ```bash
   ssh ca-engine 'test -f /var/run/reboot-required && cat /var/run/reboot-required && uname -r'
   ```
3. Confirm Docker and the engine container restart policy are enabled across boot:
   ```bash
   ssh ca-engine 'systemctl is-enabled docker && docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" club-arena-engine'
   ```
   Do **not** reboot unless `docker` is `enabled` and the container restart policy is `unless-stopped` or `always`.
4. Confirm zero live human cash or tournament hands are mid-air (`unparkedTables == 0` and `dealableTableCount` is cleanly paused or zero inside the closed maintenance window).

## Execution Steps

1. Post a custody note on GitHub Issue `#11599` naming the Chicago timestamp, current kernel (`uname -r`), and current `releaseSha`.
2. Gracefully stop the engine container before rebooting so in-memory state flushes cleanly:
   ```bash
   ssh ca-engine 'docker stop --time 30 club-arena-engine && sync && systemctl reboot'
   ```
3. Wait 60 to 120 seconds for `engine-01` to return.

## Post-Reboot Verification (Mandatory Before Closing)

1. Confirm the new kernel is active and `/var/run/reboot-required` is cleared:
   ```bash
   ssh ca-engine 'uname -r && test ! -f /var/run/reboot-required && echo REBOOT_CLEARED'
   ```
2. Verify `https://engine.smarter.poker/health` returns HTTP 200 with:
   - Exact expected `releaseSha` (unchanged from pre-reboot seal)
   - `liveness == "ok"`
   - `leadership.role == "leader"` and `leadership.errors == 0`
   - `maintenance.phase == "idle"`
   - `stalledTableCount == 0`, `wholeFleetStalled == false`, `settlementStatus == "ok"`
3. Post the verified post-reboot `/health` proof and new kernel version on GitHub Issue `#11599`.
