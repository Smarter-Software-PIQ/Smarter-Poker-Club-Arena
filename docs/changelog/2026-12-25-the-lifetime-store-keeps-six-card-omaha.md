# The platform keeps a lifetime record of six-card Omaha play, and a PLO6 decision record says what it held (2026-12-25)

PLO lane lead-26 worker plo6mem31. Record and store only: no Horse decision changes and no option is added.

## What was wrong

A Horse decision record stores, for each live opponent, how many hands the platform's lifetime profile held on him (`kh`). On Dec 23 it was stored on 98.6% of decisions and on 0 of 5,312 PLO6 decisions, and the platform kept no lifetime profile of anyone's PLO6 play. Both gaps are one cause: the lifetime store's family list was written for PLO4 and PLO5, widened to Hold'em by copying, and six-card Omaha was never added to the engine list, the table's check or its functions.

## What changed

- `server/src/engine/opponentHud/OpponentHudProfile.ts`: the families a decision can read (`HUD_FAMILIES`: plo4, plo5, nlh) and the families the store keeps (`HUD_STORE_FAMILIES`: those and plo6) are two lists. PLO6 is its own family: its own rows and population row, never a PLO5 one.
- `server/src/services/OpponentHudStore.ts`: PLO6 hands are applied, saved, caught up and verified like the other families; `kh` is written on PLO6 decisions; nothing a decision reads includes PLO6; the store keeps PLO6 only when the database says it accepts it.
- Migration `20261225070342_the_lifetime_store_keeps_a_six_card_omaha_family.sql`: the family check and the read / recent / upsert functions accept `plo6`; new `fn_opponent_hud_hands_page_v3` and `fn_opponent_hud_store_families`. The two older hand page functions are unchanged.
- `server/scripts/opponent-hud-build.ts --family plo6` rebuilds the PLO6 family alone. The Opponent HUD Backfill workflow's `family` input, which runs it, is a separate change.
- `scripts/ops/horse-opponent-memory-by-game.mjs`: PLO6 is a known gap only until the database holds its first PLO6 profile; after that, PLO6 decisions without `kh` are judged like any other game.
- The player HUD, the integrity review and every Horse option are unchanged.

## Proof

- Law `server/src/services/theLifetimeStoreKeepsSixCardOmaha.law.test.ts` (eight properties); its first two, run against main's sources, fail ("expected 0 to be 2").
- `scripts/ci/test-opponent-hud-upsert-postgres.sh` step 8 on a throwaway PostgreSQL 17: PASS.
- Root cause: `docs/horse-root-causes.d/six-card-omaha-had-no-lifetime-profile.md`.

## After release

The readback and the per-game memory read on the first boot of the release, then, once its `family` input has merged, the Opponent HUD Backfill workflow with `family = plo6` (dry-run, then apply). Until the backfill a PLO6 profile holds only the hands since the release.
