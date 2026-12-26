# Chip Dump Alerts Include Friends & Referrals Associations And Full Hand Replayer

2026-12-25.

**Why this changed.**

1. When the first chip dump alert went out at `22:29Z`, the database migration had landed ~6.5 minutes before `publish-club-arena.yml` finished publishing `/chip-review/:caseId`, and an older loaded SPA bundle hitting `NotFoundPage` never checked `build-info.json` to reload into the newly published build.
2. The critical Messenger alert and review page did not state whether the two players were associated by **Friends** or **Referrals** (for example, `Shawn954` and `hbre3zy` were both referred by `Megannicole` under club invite `SP5JPBK`).
3. `/chip-review/:caseId` did not include the **Hand Replayer** or the two dealt hands, and `hand_history` RLS restricts direct reads to the hand's participants so an owner reviewing a flagged hand could not open `/share/hand/:handId` directly.

**What changed.**

- `public.fn_ca_chip_dump_player_association(club_id, from_id, to_id)` checks direct friendships, friend requests, non-staff mutual friends, direct referrals across every referral and club-invite table, shared non-staff referrers / invite codes, and shared non-staff club agents (excluding default house staff accounts such as `kingfish`).
- `public.fn_ca_chip_dump_alert_send` includes `Player Association`, `Friends`, and `Referrals` in the critical Messenger alert and `media_metadata`, and backfills open undecided alerts on migration install.
- `public.fn_ca_chip_dump_review` returns `association` and `hand_replay` (`hand_history` plus `ca_hand_facts` hole cards and `hand_discards`) only to authorized reviewers (`fn_ca_may_review_chip_dump`).
- `ChipReviewPage` renders the Friends & Referrals association card, both players' dealt hands and board summary, and the full interactive `HandReplay` (`inspectAllCards: true` so both players' hole cards are visible across every street, even when a player folded before showdown).
- `NotFoundPage` checks `readServedBuildInfo()` once when no live table is open and reloads at most once per served SHA (`sessionStorage`) when a newer production build is already live.

**Kept by** `tests/chip-dump-associations-and-replayer.law.test.ts`, `tests/components/chipReviewPage.test.tsx`, and `tests/unit/notFoundStaleBuildReload.test.tsx`.
