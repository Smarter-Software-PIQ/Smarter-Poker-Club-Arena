Owner-ordered emergency restart of the same sealed release, done by hand and recorded after the fact.

- When: December 30 2026, 21:25:37 to 21:26:07 CST.
- Owner order (Dan, in chat, 21:25 CST), verbatim: "emergency hard reset now".
- Why: the Nightly 35K was stuck in a successor restart loop (`docs/changelog/2026-12-30-nightly-35k-restart-loop.md`).
- What ran: `docker restart -t 30 club-arena-engine` over SSH on engine-01.
- Release: unchanged. The same sealed image `sha256:efbebf943555`, release `2216a34965b8`. The seal was not touched and this was not a cutover.
- Effect: the stop used its full 30 seconds, every cash and tournament table paused for about two minutes, and the loop was cured. The 22:00 CST cycle then sealed `5c6dd7145dce` normally.
- What it lacked: it held no engine lock, checked no release unit or cycle, proved nothing afterwards, and was written only to the host side file `/var/lib/club-arena/engine-release-audit.owner-restarts.log`, not to `/var/lib/club-arena/engine-release-audit.jsonl` and not here.

This is not a precedent. A hand restart stays forbidden (`docs/ENGINE-RELEASE-RUNBOOK.md`, section 1.2 and the dated December 30 paragraph). The audited route for an owner-ordered restart of the sealed release is a separate release-control change.
