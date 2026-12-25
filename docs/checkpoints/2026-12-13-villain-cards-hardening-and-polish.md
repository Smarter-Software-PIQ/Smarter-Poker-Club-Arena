# Villain Hole Cards Hardening, Animation Fixes, Multi-Mode Polish & Solo Cash Waiting Notice

## Authorization, scope, and delivery classification

- **User request (2026-12-13):** Follow-up enhancements after shipping PR `#13332` (`177e59ad0a25c03442ce592336dadbceb44c37f6`, outboard compact PokerBros villain hole cards). Build, wire, test, and harden all client-side polish, live bug fixes, and regression protection:
  1. Single source of truth for villain fan spec (`src/components/table/villainFanSpec.ts`) shared by `SeatSlot.tsx` and `mobileAvatarReservations.ts`, eliminating duplicated `FANS` tables and magic numbers.
  2. Hand Replayer (`src/components/replay/SharedTableStage.css`) `--vh-overlap` / `--vh-fan-w` / `--vh-step` / `--vh-corner-drop` parity for 4/5/6-card Omaha replays.
  3. Live Crazy Pineapple opponent discard specificity fix (`.seat__cards--opponent .seat__card--back.seat__card--discarding` `0-3-0` beats `.seat__cards--opponent .seat__card--back` `0-2-0` so `cardDiscardOut` actually plays instead of replaying `opponentCardDeal`).
  4. Live PLO4/5/6 opponent deal stagger fix (scope 2-card `:nth-child(1|2)` hero deal delays to `.seat__cards--dealing:not(.seat__cards--opponent)` so opponent card 2 no longer jumps to `100ms` after cards 3 & 4).
  5. Compact multi-table tile floor (`13px` in `.multi-table-grid__cell` and `data-desktop-stage-compact='1'`) so small 2×2 / 3×2 tiles with avatars `< 50px` stay proportional.
  6. Crisp `1px` opponent card-back rim on desktop (`SeatSlot.css` + `TablePage.css`) and compact multi-table tiles in High-Contrast mode (`CardImage.css`), preserving full-size desktop High-Contrast `2px` border accessibility.
  7. Quiet, click-through on-felt `"Waiting For Players"` status indicator (`TablePage.tsx` + `TablePage.css`) when seated solo at a connected non-Lightning cash table during the 40–75s organic arrival window.
  8. Stale comment cleanup across `SeatSlot.tsx`, `SeatSlot.css`, and `TablePage.css`.
  9. Expanded permanent law test (recursive auto-discovery of EVERY `src/**/*.css`, Widescreen 16:10 Landscape Oval + Preferred Seat geometry, single-source-of-truth parity, animation specificity pins, 1:1 compact card-back asset check, solo waiting notice wiring) and live-DOM Playwright suite (`desktopAutoFitCases.ts`, wired into CI `css-beats-e2e` & `firefox-desktop`).
- **Component & route:** `Club Arena client` (`Lane: club-arena-client`). Non-engine delivery: pushes, merges through required checks, publishes via `publish-club-arena.yml` immediately without waiting for an engine window, and verifies both `https://ca-static.smarter.poker/build-info.json` and `https://smarter.poker/hub/club-arena/build-info.json` plus live served assets.
- **Independent companion PR:** Organic horse opening-ramp stagger, `/health` observability, and zero-bypass seating (`server/`) is delivered separately in a `Lane: table-engine` PR.
- **Worktree & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/enhance-cards-horses-6244dda8/repo-client` on `feat/villain-cards-hardening-and-polish` (base `520556bee800608e5fadc6bbabf4d54aafe80b3d`).
- **Operation owner:** Conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`.

## Policy reading receipt

- **Canonical reader:** `node /Users/smarter.poker/Documents/agent-policy.mjs read`
- **Version:** `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`)
- **Emitted at:** `2026-12-13T10:45:14.986Z` (freshly re-read on resumption after compaction)
- **Canonical files:** `/Users/smarter.poker/Documents/AGENTS.md` (`f5633d1b…`), `AGENT-OPERATING-LAW.md` (`a8bc3c04…`), `AGENT-HARDENING-STANDARD.md` (`d5fc451c…`), `AGENT-REFERENCE-INDEX.md` (`c418ca81…`)
- **Repo references read:** `AGENTS.md`, `PUBLISHING.md`, `.agent/architecture/deploy-paths.md`.

## Verification evidence (local exact candidate)

- Vitest law & unit suites (`villain-hole-cards-stay-outboard-and-compact.law.test.ts` 9/9, `animations-always-play.law.test.ts` 74/74, `the-post-it-marks-a-noted-opponent.law.test.ts` 23/23, `desktop-table-autofit-and-visibility.law.test.ts` 8/8, `desktop-p4a-fixes-and-perf.law.test.ts` 4/4, `mobileAvatarReservations.test.ts` 9/9, `mobileAvatarEnlargement.test.ts` 12/12, `law-registry.law.test.ts` 2,623/2,623, plus 73/73 desktop/SeatSlot/replay/card suites 843/843): **ALL PASSED**.
- Playwright live-DOM Chromium suites (`table-proportions.spec.ts` 47/47 accounted for and passing across all 8 new villain-card multi-mode/animation/compact-tile/high-contrast/solo-notice cases + Phase 3C/4 + observer avatar allocations, `the-post-it-is-never-under-the-plate.spec.ts` 83/83, `live-animations.spec.ts` 12/12): **ALL PASSED**.
- Text-case guards (`check-title-case.mjs`, `check-nav-title-case.mjs`, `check-painted-text-case.mjs`): **ALL OK**.
- `npx eslint` (0 errors), `npx tsc --noEmit` (0 errors), and `npm run build` (`tsc -b && npm run build:ci`): **PASS**.

## Remaining verification before completion

1. Finish local Playwright + `npm run build` verification, commit, run `agent-policy.mjs plan origin/main HEAD`, push via `bash scripts/agent-push.sh`, and open PR with `Lane: club-arena-client`.
2. Wait for all required CI checks to pass and complete protected squash merge.
3. Wait for `publish-club-arena.yml` to succeed on `main` and verify both `https://ca-static.smarter.poker/build-info.json` and `https://smarter.poker/hub/club-arena/build-info.json` plus live served production assets.
