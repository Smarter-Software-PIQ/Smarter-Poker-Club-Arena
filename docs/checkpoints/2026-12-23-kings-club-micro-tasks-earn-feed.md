# Checkpoint: Kings Club Micro Tasks Earn Diamonds feed

- Authorization: owner task to wire Kings Club promotions Micro Tasks to `/api/offerwall/feed`, ship, squash-merge, verify live.
- Operation owner: `@kings-club` (Phase 6, PR `#14122`, branch `cursor/kings-club-micro-tasks-feed-568c`).
- Scope: Club Arena client promotions page and ClubPromotions Micro Tasks section. Exclusions: no new offerwall partner signups, no external links except app stores via `/api/offerwall/out`, no engine changes.
- Acceptance: feed called with session JWT; cards show image, title, Diamonds, time, category; featured survey (`smarterpoker` / `smarter`) first; badge count real; internal start only; completed and blocked hidden; loading, empty, signed-out, session-error handled.
- Checkout: `/Volumes/SmarterWork/agent-work/extreme-capacity/agy-earn-diamonds-944dd95e/ca-worker` branch `cursor/kings-club-micro-tasks-feed-568c`
- Policy: version 2.9, canonical manifest `67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6` read `2026-12-23T07:52:54.756Z`, portable manifest `dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038` read `2026-12-23T07:56:39.300Z` at `586cd66ec1fc1ec93814dfea6278becb160c0d72`.
- Component: Club Arena client, non-engine (`engineActivationRequired: false`).
- Close-out of fixes:
  1. `startMicroTask` session-read error binding (`src/lib/earnDiamondsFeed.ts`): `startMicroTask` destructured `{ data: { session } }` from `supabase.auth.getSession()` without binding `error`, failing `tests/unit/discardedErrorReadRatchet.test.ts` on `Client Unit Tests shard 1` (run `51273717045`, job `158390128458`) and leaving session-read failures unreported. Reproduced locally on `586cd66ec1` (1/16 failed in `discardedErrorReadRatchet.test.ts`). Fixed in `src/lib/earnDiamondsFeed.ts` by binding `error: sessionError`, calling `reportError`, and withholding stale token use on error; hardened by the AST ratchet plus unit test in `tests/unit/earnDiamondsFeed.test.ts`.
  2. `isFeaturedPlayerSurvey` World Hub provider alignment (`src/lib/earnDiamondsFeed.ts`): added `provider === 'smarterpoker'` matching World Hub `SURVEY_PROVIDER = 'smarterpoker'` (`PR #4593`); hardened by unit test in `tests/unit/earnDiamondsFeed.test.ts`.
- Next: run local vitest & tsc prechecks on SSD2, push via `scripts/agent-push.sh`, watch PR `#14122` required checks to 100% green, protected squash-merge, watch `publish-club-arena.yml`, and verify both `build-info.json` endpoints plus live 390x844 phone view.
