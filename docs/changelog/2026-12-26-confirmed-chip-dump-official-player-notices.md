# Confirmed Chip Dump Official Player Notifications & End-To-End Hardening (2026-12-26)

## Root Causes & Permanent Fixes

1. **Confirmed Chip Dump Official Player Notifications (`supabase/migrations/20261227013435_confirmed_chip_dump_official_player_notices.sql`):**
   - **Why It Broke:** `public.fn_ca_chip_dump_confirm(uuid, text)` only inserted a single bell notification for `recipient_id` when `fn_ca_chip_dump_held_by(case_id, recipient_id) > 0`, sent nothing when the recipient had already moved the held lot, sent nothing to `source_user_id`, and never sent a Messenger message from **Smarter.Poker Official** (`2d1cd6c3-5700-4af9-a271-d4863fdab20d`).
   - **Permanent Fix:** Added `public.fn_ca_chip_dump_notify_confirmed_players(uuid)` and wired `public.fn_ca_chip_dump_confirm(uuid, text)` to deliver idempotent direct Messenger notices (`fn_send_message_once`), in-app bell notifications, and push outbox intents from **Smarter.Poker Official** to both non-Horse players (`source_user_id` and `recipient_id`) on every confirmation.
2. **Folded Non-Hero Cards On SharedTableStage (`src/components/table/SeatSlot.tsx`):**
   - **Why It Could Regress:** Opponent seats (`!player.isHero`) hid `.seat__cards--opponent` once `player.status === 'folded'`, even when `showCards` was enabled by `inspectAllCards: true`.
   - **Permanent Fix:** Keep `.seat__cards--opponent` mounted and dimmed with `seat__cards--folded` whenever `player.showCards && player.holeCards.length > 0`.
3. **Run-It-Twice Multi-Board Summary & Clickable Prior Hands (`src/pages/ChipReviewPage.tsx`):**
   - **Why It Could Regress:** Multi-board (`rit_boards`) hands previously displayed only `boards[0]` in the top comparison summary, and `between_them` rows were unlinked text.
   - **Permanent Fix:** Render every board (`Board 1`, `Board 2`, ...) and link each prior promo hand between the two players directly to `/chip-review/:caseId`.
4. **Clickable Alert Links In Floating Messenger Dock (`src/components/messenger/dock/MessengerChat.jsx`):**
   - **Why It Could Regress:** Unlike `/hub/messenger` (`MessageBubble.js`), the floating Messenger Dock rendered plain-text URLs unlinked.
   - **Permanent Fix:** Linkify `http(s)://` URLs in `MessengerChat.jsx` into `.dock-message-link` anchors.

## The install was refused, and why (2026-12-27)

`20261227013435` was refused at 1:22 AM Chicago with `Message Request Conflicts With Previous Send`, and no engine build
made after it could be certified. Both players of the first case had been told by hand on December 25 at 9:14 PM under the
same request id, in slightly different words, and `fn_send_message_once` refuses one request with two texts. The function
now asks for the receipt first and leaves a notice that was sent exactly as it was. The test world had no
`fn_send_message_once`, so the only path production takes was never played; it is now.
