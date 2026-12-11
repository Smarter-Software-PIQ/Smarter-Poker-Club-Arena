# The Digest's Two Attention Items Name Their Cause (2026-12-11)

The 2026-12-11 daily digest listed two items under Needs Your Attention: "1 engine deploy attempt did not ship" and "1 drift incidents are open past their deadline".

## 1 Engine Deploy Attempt Did Not Ship

Attempt 1581 (run 48546418984-1, target c7967faa4c4a, 12:35 UTC 2026-12-10) was refused at admission by the host transaction with `foreign runtime ownership is unreadable`: unattended-upgrades re-executed systemd at 06:34:41 CST and `newer_release_in_flight any` read empty unit states. Nothing was mutated, production kept serving a12559230a06, and c7967faa4c4a shipped inside 002233c5680d at 16:04 UTC the same day (attempt 1582). The cause is fixed and live: #13078 pins apt-daily and apt-daily-upgrade outside every release window, and #13122 re-reads an empty unit state before refusing. Both are in production a195e7db5d9a.

Why the class kept coming back unseen: seven refused cutovers in thirty days were each recorded only as "failed at stage observe (exit 1)". Their causes differed (12-08: no restart certificate with enough proof time; 12-10: the systemd re-exec) and were readable only in the Actions log, so the ledger and the digest could never show which cause repeated. The release step's exit trap now carries the transaction's first FATAL into the receipt. Law: `tests/a-refused-cutover-receipt-names-the-host-refusal.law.test.ts`.

## 1 Drift Incident Open Past Its Deadline

Incident e1bedf07 (orphaned-checks:2026-12-11, source fn_ca_orphaned_checks_watch) named `reward_integrity_snapshot_v1`, the World Hub Rewards admin API reader shipped 2026-12-09. It is an app door the API calls with the hashes to check, not a Club Arena sweep. The detector picks candidates by name and excluded other products by a hand-kept prefix list (trivia_, pnm_), so every new World Hub product reopened the same false incident (2026-11-25 trivia, 2026-12-10 and 12-11 reward). The rule is now structural: a name ending in _v<digits> that does not start with fn_ is an app API contract, never a candidate; Club Arena fn_ checks stay watched. The reward RPC also has an exemption row with its reason. Migration `20261211150000_a_versioned_app_rpc_is_a_door_not_an_unrun_check.sql`. Law: `tests/a-versioned-app-rpc-is-a-door-not-an-unrun-check.law.test.ts`.
