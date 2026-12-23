# A replaced origin is rebound by review

**What broke.** The private-record gateway could not be published. The host refused every activation; the old gateway (`23a8c4dc1b9e`) kept serving, so players lost nothing, but every gateway fix since waited (issue #13928).

**Cause.** `/etc/club-arena/private-record-gateway-host.json` records the hash of the origin's `/etc/machine-id`. The static origin was moved from `estate-ci-1` (cpx31) to the `ca-static` box (cpx11) on 2026-12-12/13, keeping its IP (`docs/ci-runner-topology.md`, `docs/ops/host-hardening-2026-12-11.md`). The read-only inspections agree: the machine identity they reported on 2026-10-29 (run 40841122137) and on 2026-12-22 (run 50961063622) differ, and free disk fell from 99 GB to 34 GB and available memory from 7.3 GB to 1.5 GB, the size of the smaller box. The gateway files came across; the machine id did not.

**How it got in.** The check was right and had no way forward. Bootstrap is first-install only, the migration had no step for the record, and nobody was told until a gateway release was tried. The host's copies of the activation and host-identity helpers were also older than main, and no output said so.

**Fix.** A new publisher component, `private-record-rebind` (`scripts/ci/private-record-gateway-rebind.mjs`, `private-record-gateway-rebind-transport.mjs`, job `rebind-record-gateway-host`). It replaces that one value and the four helper files, all or none, with a root-only dated backup and a rollback, only when `originIsThisMachine` is the only failed condition and the host proves it is the established origin. It is a dry run unless the payload carries `rebind_apply: true`. It restarts nothing. Procedure, answers and undo: `infra/ca-origin/PRIVATE-RECORD-GATEWAY.md`.

**So it is noticed next time.**

- `private-record-inspect` lists installed against reviewed helper hashes, warns when they differ or when activation would be refused, and reports whether `/usr/bin/gh` and `/usr/bin/python3` are present.
- The hourly audit (`private-record-gateway-freshness.mjs`, #13935) already opens one issue when a gateway change on main has waited 48 hours. It cannot see a changed machine id by itself; its issue now names this cause and the procedure.
- `infra/ca-origin/README.md` makes inspect and rebind the last step of replacing the origin host.

**Not changed here.** The engine host was right-sized the same week. If that was a new installation, the recorded engine identity is the old engine's: the check still passes, because an old identity also differs from the origin's, but it is no longer evidence about the current engine. Refreshing it needs its own review.

Nothing in this change has run against the origin.

Guards: `scripts/ci/private-record-gateway-rebind.test.mjs`, `tests/a-replaced-origin-is-rebound-by-review.law.test.ts`.
