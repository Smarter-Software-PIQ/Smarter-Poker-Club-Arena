# 2026-12-21: A Horse Replay Names The Memory It Decided From

Tooling and records only. No Horse decision changes, no option, no migration.

- The replays of recorded Horse decisions (`server/scripts/horse-memory-replay.ts`, `server/scripts/audited-node-option-replay.ts`) decide from the deciding Horse's own memory by default, restarted at every engine boot. The one pooled memory they used before is available only by name (`--pooled-memory`). Every output header, guard report and scorer row says which one was used.
- They can decide with the published runtime settings (`--runtime-settings`), so an option published for one game no longer acts in the other.
- The option guard pulls the settings, the No Limit lifetime profiles and the shown No Limit river bets, refuses to judge a replay on any other memory, and no longer caches a day that is still running.
- 24 option authority files carry a dated note: which memory their grade used, and the numbers read again on seen hands. No verdict line changed.
- Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.
