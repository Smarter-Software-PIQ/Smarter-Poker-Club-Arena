# Crisp, Moire-Free Villain Card Backs Across All 12 Designs

## Authorization, scope, and delivery classification

- **User request (2026-12-13):** Following PR `#13332` and `#13335`, the owner reported with screenshot evidence (`media_1797178488739_73b3080f.jpg`) that the compact villain card backs looked broken, distorted, and not clean or crisp, and directed: _"CLEAN THOSE UP FOR ALL CARDS BACKS, NOT JUST THE RED CARDS, BEFORE CALLING THIS COMPLETED."_
- **Component & route:** `Club Arena client` (`Lane: club-arena-client`). Non-engine client delivery: pushes, merges through required checks, publishes via `publish-club-arena.yml` immediately without waiting for an engine cutover window, and verifies both `https://ca-static.smarter.poker/build-info.json` and `https://smarter.poker/hub/club-arena/build-info.json` plus live served assets (`public/cards/backs/table/compact/*.webp` and CSS bundles).
- **Worktree & branch:** `/Volumes/SmarterWork/agent-work/extreme-capacity/crisp-villain-backs-6244dda8/repo-client` on `fix/crisp-villain-card-backs-all-designs` (base `e7dd25827da`).
- **Operation owner:** Conversation `6244dda8-b1fb-44ec-8688-3794bd27ce82`.

## Policy reading receipt

- **Canonical reader:** `node /Users/smarter.poker/Documents/agent-policy.mjs read`
- **Version:** `2.9` (`manifestSHA256: 67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`)
- **Emitted at:** `2026-12-13T10:45:14.986Z`
- **Canonical files:** `/Users/smarter.poker/Documents/AGENTS.md` (`f5633d1b…`), `AGENT-OPERATING-LAW.md` (`a8bc3c04…`), `AGENT-HARDENING-STANDARD.md` (`d5fc451c…`), `AGENT-REFERENCE-INDEX.md` (`c418ca81…`)
- **Repo references read:** `AGENTS.md`, `PUBLISHING.md`, `.agent/architecture/deploy-paths.md`.

## Root cause — why and how all villain card backs looked broken and distorted

1. **Nyquist moire distortion on naive downscales (`public/cards/backs/table/compact/*.webp`, commit `cfe6f10e9bd`):** Commit `#10308` replaced all 12 `compact/*.webp` assets with `96x144` naive downscales of dense 320x480 casino prints (15-column diagonal red lattice, 30-line herringbone, 40-ray sunburst, fine Victorian filigree) with ~11% blank opaque white paper margins baked into all four edges. Scaled down to 15–26px CSS width and rotated ±3.5°–±10.5°, those fine patterns broke below Nyquist frequency into horizontal zebra stripes and diagonal jagged blotches across all designs.
2. **Aspect-ratio letterboxing & blue fallback bleed (`TableVisualHotfix.css:441-455`):** `.table-page .seat .card-image--back .card-back` forced `border: 1px solid var(--cb-border) !important` together with `background-size: contain, cover !important`, shrinking the inner box from 2:3 (`16x24`) to `14x22` (`0.636`), letterboxing the image and leaking `#35598f` blue strips, while outer `.seat__card--back` painted `background-color: #35598f !important` behind rounded corners.
3. **5-layer concentric border halo (`TablePage.css`, `SeatSlot.css`, `TableVisualHotfix.css`):** Stacked a bright white outer `box-shadow` (`0 0 0 1px white`), a colored CSS border (`--cb-border`), an inset highlight shadow, baked white paper margins, and baked hairline rings into ~3px per edge.
4. **Parent `filter: drop-shadow(...)` bitmap raster blur (`SeatSlot.css:1890, 2111, 2115, 5958, 6013, 6182`):** Applying `filter: drop-shadow(...)` to `.seat__cards--opponent` (including `.seat--active` and `.seat--winner`) forced browsers to flatten rotated mini cards into a low-res bitmap layer before compositing.

## Hard-coded source fix & permanent hardening

- **All 12 compact card-back assets (`public/cards/backs/table/compact/*.webp`):** Replaced all 10 canonical designs (`classic_red`, `classic_blue`, `royal`, `neon`, `diamond`, `gold`, `carbon`, `holographic`, `club-branded`, `diamond-foil`) plus legacy aliases (`dragon`, `galaxy`) with purpose-crafted, full-bleed, moire-free high-DPI `160x240` lossless WebP prints supersampled 4x (`640x960`) from crisp vector SVG emblems tailored to each deck's palette and identity. Passes byte-for-byte through `scripts/optimize-dist-media.mjs` (`cards/backs/table/` maxDim: 0). Full-size `320x480` prints (`public/cards/backs/table/*.webp`) remain untouched for large cards and Table Studio picker tiles.
- **`src/components/table/CardImage.css`:** Tuned `@container playing-card (max-width: 40px)` (covers all opponent villain cards, Studio 18x27 previews, and xs/sm mucked cards while keeping 44x66 Studio catalog tiles on full prints) to paint `background-size: cover, cover` with crisp white `border-color: rgba(255, 255, 255, 0.95)`.
- **`src/components/table/TableVisualHotfix.css`:** Kept the base fallback chain intact (`cardBackFallbackPaints.test.ts`), made outer `.seat__card--back` transparent + `overflow: hidden` so zero blue corner fringe peeks out, and added full-bleed `background-size: cover, cover !important` + single crisp `1px solid rgba(255, 255, 255, 0.95) !important` stock rim on normal villain backs while preserving Desktop High-Contrast `2px` borders and `[data-reward-deck='true']` custom decks.
- **`src/components/table/SeatSlot.css` & `src/pages/TablePage.css`:** Removed double white outer `box-shadow` rings and parent `filter: drop-shadow(...)` blur (including on `.seat--active` and `.seat--winner`), replacing them with crisp per-card dark contact separation shadows and per-card cyan/gold active/winner glows while keeping `filter: var(--sp-note-scene, none)` intact for Post-It spotlight dimming.
- **Permanent regression locks:**
  - `tests/villain-hole-cards-stay-outboard-and-compact.law.test.ts` (`9/9`): parses every `compact/*.webp` binary header to enforce valid WebP, `>= 160x240` Retina dimensions, and exact `2:3` aspect ratio; bans double white outer `box-shadow` rings on opponent `.seat__card`, bans parent `filter: drop-shadow(...)` on `.seat__cards--opponent`, and pins full-bleed `cover` + single crisp white rim + transparent outer wrapper.
  - `tests/e2e/support/desktopAutoFitCases.ts` (`31/31`): verifies live computed styles on normal villain backs (`filter === 'none'`, transparent outer wrapper, zero white outer shadow ring, `backgroundSize` contains `cover` and not `contain`, `1px` bright white border) alongside High-Contrast Phase 3C/4 (`>= 2px`) and compact tile (`1px`).

## Local verification evidence

- Vitest suites (`villain-hole-cards-stay-outboard-and-compact.law.test.ts` 9/9, `cardBackArtResolves.test.ts` 4/4, `cardBackCatalog.test.ts` 24/24, `cardBackFallbackPaints.test.ts` 5/5, `desktop-table-autofit-and-visibility.law.test.ts` 8/8, `desktop-p4a-fixes-and-perf.law.test.ts` 4/4, `the-post-it-marks-a-noted-opponent.law.test.ts` 23/23, `sharedTablePresentation.test.ts` 12/12, `mobile-hand-replayer-matches-live-table.law.test.tsx` 7/7, `TableStudioGameplayPreview.test.tsx`, `law-registry.law.test.ts` 2,623/2,623): **2,722/2,722 passed**.
- Playwright live-DOM Chromium: `table-proportions.spec.ts` (**31/31**), `the-post-it-is-never-under-the-plate.spec.ts` (**83/83**).
- Visual browser inspection of all 10 canonical designs at both `23.5–26.3px` (2-card NLH & 4-card PLO4) and smallest `17px` mobile floor: crisp, sharp, zero moire, zero distortion.
- `eslint`, `check-title-case`, `check-painted-text-case`, and `npm run build`: verifying on exact candidate before push.
