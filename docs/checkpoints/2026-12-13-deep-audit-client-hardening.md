# Checkpoint — Deep Audit Client Hardening (Card Backs, Villain Layout, Animations & Solo Waiting Notice)

- **Date:** 2026-12-13
- **Policy receipt:** Policy `2.9`, manifest SHA-256 `67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`, emitted `2026-12-13T17:39:17.094Z`.
- **Component classification:** Non-engine `Club Arena client` (`publish-club-arena.yml` → Hetzner static + live `build-info.json` + live asset/CSS verification; no engine activation dependency).
- **Branch:** `fix/deep-audit-villain-backs-layout-and-wiring`
- **Owner:** Antigravity conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`

## Root Causes Fixed Permanently

1. **30-day HTTP/SW stale card-back cache hazard:** Versioned compact backs under `public/cards/backs/table/compact-v2/*.webp` (`CARD_BACK_COMPACT_VERSION = 'compact-v2'` + `cardBackCompactImageUrl()`), keeping legacy `compact/*.webp` synced for in-flight old bundles during deploy.
2. **Spade pinhole artifacts, 5:7 inner frame clipping, AI-smeared `carbon.webp`, & 3D-box Reward Decks:** Rebuilt all 12 compact WebPs (`160×240` lossless `VP8L`, single-contour spade with 0 interior dark pixels, balanced `14px` top/bottom safe inset), rebuilt full-res `public/cards/backs/table/carbon.webp` (`320×480` geometric herringbone), and added 4 flat `2:3` full (`320×480`) + compact (`160×240`) reward deck card backs (`reward-{cobalt,midnight,ice,bluesteel}.webp`) wired via `useRewardAppearance.ts` without breaking `deckImage` shop icons.
3. **Fallback palette mismatches, `contain` vertical pillarbox seams, preloading & `DealAnimation`/Replay wiring:** Synchronized all 12 `--cb-gradient`/`--cb-border` & `--card-back-gradient`/`--card-accent` tokens, switched full-res backs to full-bleed `cover, cover`, preloaded full + compact-v2 backs via `loadTableImage` in `TablePage.tsx`, wired real compact WebP art & neutral shadows into `DealAnimation`/`RecordedDeal`, stamped `data-cards-theme` on `SharedTableStage`, and threaded `cardBack` into `HandDetailModal`, `HandDetailView`, `HandReplay`, and `TableModalsLayer`.
4. **Smarter HUD inboard villain-card flip (`HudSeatBox.tsx`):** Removed `spots[1]` inboard flip so closed villain fans never cross onto the rail/felt under HUD Seat Box.
5. **Disconnected mid-hand opponent cards vanishing (`SeatSlot.tsx`):** Included `player.status === 'disconnected'` so live disconnected opponents retain visible face-down hole cards until folded.
6. **Desktop active/winner card-glow specificity regression (`SeatSlot.css` / `TablePage.css`):** Consolidated onto `--vh-card-shadow` and removed 4 desktop `box-shadow` overrides so `.seat--active` cyan & `.seat--winner` gold glows render cleanly on desktop and mobile.
7. **Tournament top-cap showdown centering, 10-max portrait shrink, universal `--vh-corner-drop`, 16:10 landscape plate width, Hero custom-slot alignment, Crazy Pineapple discard `fanCount` & replay discard decrement, showdown flip `perspective`/PLO4-6 stagger/`holeCards` race, & `useProtectedCardLayout` showdown obstacle coverage:** All fixed at authoritative sources.
8. **Solo cash `"Waiting For Players"` readiness & cross-PR collision:** Extracted pure tested `shouldShowCashSoloWaitingNotice()` + `countReadyCashPlayers()` excluding sitting-out/away/buying-in/busted seats, Lightning anchor/handoff/halted states, `DisconnectToast`, `!isActive`, and showdown holds, plus CSS `:has(...)` yield above `--sp-brand-top`.

## Verification Evidence

- Pixel-verified 0 spade pinholes (`minLuma >= 230.1`), 21/21 lossless `VP8L` WebP headers & dimensions, visually inspected all generated contact sheets & `reward-ice.webp`.
- 19 Vitest suites (2,855/2,855 tests passed), 14/14 Chromium desktop/villain Playwright specs + full `table-proportions.spec.ts` & `the-post-it-is-never-under-the-plate.spec.ts` Chromium specs passed.
- `tsc -b`, `npm run build:ci`, byte-identical `dist/` media check, `check:title-case`, `check:painted-text`, and ESLint (`0 errors`) all passed.
