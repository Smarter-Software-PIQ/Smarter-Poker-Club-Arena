# Villain Hole Cards Outboard Placement and Compact Sizing

## Authorization, scope, and delivery classification

- **User request (2026-12-13):** Villain face-down hole cards regressed onto the wrong (inboard) side of the name/chip box, grew far too large, and touched the table felt. Restore PokerBros-matching outboard placement (right of name/chip box on right-side seats, left of name/chip box on left-side seats, outer edge above the box, never touching the table) and compact scale, identify why and how it broke, and harden it permanently so it cannot regress.
- **Component & route:** `Club Arena client` (`Lane: club-arena-client`). Non-engine UI/CSS/layout change using existing engine APIs — merges and publishes immediately via `publish-club-arena.yml` with zero engine-window dependency.
- **Independent companion PR:** The 40-second minimum horse join delay at new tables (`server/`) is delivered in a separate `Lane: table-engine` PR to keep client delivery unblocked by engine cutover windows.
- **Worktree & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/horse-join-villain-cards-6244dda8/repo` on `fix/villain-hole-cards-outboard-and-size` (base `b183bcfd58d`).
- **Operation owner:** Conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`.

## Policy reading receipt

- **Canonical reader:** `node /Users/smarter.poker/Documents/agent-policy.mjs read`
- **Version:** `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`)
- **Emitted at:** `2026-12-13T06:57:47.179Z` (freshly re-read on resumption after compaction)
- **Canonical files:** `/Users/smarter.poker/Documents/AGENTS.md` (`f5633d1b…`), `AGENT-OPERATING-LAW.md` (`a8bc3c04…`), `AGENT-HARDENING-STANDARD.md` (`d5fc451c…`), `AGENT-REFERENCE-INDEX.md` (`c418ca81…`)
- **Repo references read:** `AGENTS.md`, `PUBLISHING.md`, `AGENT-PLAYBOOK.md`, `MOBILE_VISUAL_LOCK.md`, `.agent/architecture/deploy-paths.md`, `ops/ownership.json`.

## Root cause — why and how it broke

1. **Mobile portrait inboard flip (PR `#10725`, commit `a70600c1968`, 2026-11-13):** Added media-query overrides inside `@media (min-width: 481px) and (max-width: 640px) and (orientation: portrait)` in `src/components/table/SeatSlot.css` flipping `.seat--cards-left` to `left:` (`--vh-dir: 1`) and `.seat--cards-right` to `right:` (`--vh-dir: -1`), swapped the Post-It shoulder to compensate, set `inward: crownCaption` in `src/components/table/mobileAvatarEnlargement.ts`, and called `placeHiddenFans` in `src/hooks/useProtectedCardLayout.ts`.
2. **Desktop inboard propagation (PRs `#13216` `56989cc8426`, `#13291`, `#13310`, `#13320`, 2026-12-11..12):** Replicated the same inboard flip across all three desktop responsive blocks in `SeatSlot.css`, `src/components/replay/SharedTableStage.css`, and `useProtectedCardLayout.ts` (`desktopInwardFans` / `desktopFineShortInwardFans` / `placeHiddenFans`), pushing closed villain hole cards directly onto the table rail/felt.
3. **Oversized face-down card inflation (PR `#13327`, commit `150ac7e0381`, 2026-12-13 00:10 CST):** Overrode `--vh-card-h` on `.seat__cards--opponent:not(.seat__cards--revealed)` in `SeatSlot.css` and `src/pages/TablePage.css` to `max(38px, calc(var(--seat-avatar-size, 84px) * 0.56))` and `max(46px, calc(var(--seat-avatar-size, 84px) * 0.66))` (and `0.42x` in desktop blocks), doubling the closed fan dimensions relative to the PokerBros rosette scale (`0.346 * avatar`).
4. **Why earlier guards missed it:** Previous CSS guards only inspected the base unnested selector and missed `@media` / `.table-page--desktop-stage` overrides, while desktop hardening law tests encoded the regressed inboard/oversized rules as expectations.

## Hard-coded source fix

- **`src/components/table/SeatSlot.css`:** Removed the 481–640px portrait inboard card-flip rules and Post-It shoulder swap (preserving `--sp-bust-scale` for `mobile-avatars-never-ratchet-smaller.law.test.ts`). Removed all desktop inboard card-flip rules and oversized `--vh-card-h` overrides (`0.42x` / `0.56x` / `0.66x`) across all three desktop blocks, restoring the canonical PokerBros rosette formula (`--vh-card-h: max(17px, calc(var(--seat-avatar-size, 84px) * 0.346))`, `--vh-overlap: calc(var(--vh-card-w) * (0.8 + max(0, var(--vh-n) - 2) * 0.2))`, `--vh-step-f: var(--vh-step-f-base, 0.3)` — keeping 2-card Hold'em at exact `0.8` while tucking wider 4/5/6-card Omaha fans so rotated outer cards stay inside 600px phone viewports on lower 6-max rail seats without ever moving inboard). Kept active-hand gold rim, `z-index: 11`, crisp card-back rim, and revealed-over-bounty `z-index: 12`.
- **`src/components/table/mobileAvatarReservations.ts`:** Mirrored `--vh-overlap = (0.8 + Math.max(0, n - 2) * 0.2) * w` in `hiddenFanReservations(...)` so mobile avatar reservations match CSS for 2/4/5/6-card games.
- **`src/pages/TablePage.css`:** Removed the oversized `--vh-card-h` (`0.56x` / `0.66x`) overrides on closed opponent fans while preserving Hero cards, chips, dealer button, typography, and crisp card-back rim.
- **`src/components/replay/SharedTableStage.css`:** Restored compact `0.346 * avatar` sizing and removed `.seat--cards-left`/`.seat--cards-right` inboard flip rules so hand replayer matches live tables.
- **`src/hooks/useProtectedCardLayout.ts`:** Removed `desktopInwardFans`, `desktopFineShortInwardFans`, `inwardFans`, and all `placeHiddenFans(...)` invocations; always clears `--sp-fan-clear-x` / `--sp-fan-clear-y` on closed opponent fans.
- **`src/components/table/mobileAvatarEnlargement.ts`:** Updated `hiddenFanReservations` to `inward: false`.
- **`src/lib/protectedCardPlacement.ts`:** Added an explicit `stayOutboard` acceptance guard in `placeHiddenFans` so no call site can ever shift a `.seat--cards-left` or `.seat--cards-right` closed fan inboard toward the table felt.
- **Updated stale desktop law/e2e expectations** that previously asserted the regressed inboard/giant values (`tests/desktop-table-autofit-and-visibility.law.test.ts`, `tests/desktop-p4-deep-hardening.law.test.ts`, `tests/desktop-p4b-cardbacks-wings-export.law.test.ts`, `tests/desktop-p4d-fullscreen-splitscreen-recovery.law.test.ts`, `tests/desktop-p5-cross-browser-bulletproofing.law.test.ts`, `tests/e2e/support/desktopAutoFitCases.ts`).

## Permanent hardening & regression proof

- **New law test:** `tests/villain-hole-cards-stay-outboard-and-compact.law.test.ts` (registered in `docs/laws.d/tests-villain-hole-cards-stay-outboard-and-compact.md`).
- **Fails-before proof (on unmodified `origin/main` `b183bcfd58d`):** 6 of 7 assertions failed, catching 21 left-side inboard flips, 21 right-side inboard flips, inflated `--vh-card-h` (`0.42x`/`0.56x`/`0.66x`), 481–640px Post-It swap, and JS `inwardFans`/`placeHiddenFans` hooks.
- **Passes-after proof:**
  - `npx vitest run` across 19 related suites (including `villain-hole-cards-stay-outboard-and-compact.law.test.ts` 7/7, `law-registry.law.test.ts`, all desktop P3/P4/P5/autofit laws, mobile avatar/replayer/Post-It laws, `seatCardsAndPlate.test.tsx`, `protectedCardPlacement.test.ts`, `mobileAvatarReservations.test.ts`, `shipped-invariants.test.ts`): **2,918/2,918 passed** (plus P3c/P4c 7/7).
  - `npx tsc --noEmit`: **0 errors**.
  - `npx eslint` on all changed `.ts` files: **0 errors, 0 warnings**.
  - `npm run build` (`tsc -b && npm run build:ci`): **passed** (0 errors).
  - Playwright Chromium `tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts`: **83/83 passed**.
  - Playwright Chromium `tests/e2e/table-proportions.spec.ts -g "desktop|Phase 4|Phase 5|bulletproofing|split-screen"`: **41/41 passed**.
  - Visual Chromium screenshot inspection across 9-max desktop (1280×800), 9-max mobile portrait (540×960), and 6-max desktop (1280×800): 100% of opponent cards strictly outboard above outer plate edge, compact PokerBros scale, `overlapsOval: false` on every seat.

## Remaining verification before completion

1. Push branch via `bash scripts/agent-push.sh` (full pre-push hook) and open PR with `Lane: club-arena-client`.
2. Wait for all required CI checks to pass and complete protected squash merge.
3. Wait for `publish-club-arena.yml` to succeed on `main`.
4. Verify live deployed SHA in both `https://ca-static.smarter.poker/build-info.json` and `https://smarter.poker/hub/club-arena/build-info.json`, plus verify served production CSS contains the outboard placement and compact `0.346` scale.
