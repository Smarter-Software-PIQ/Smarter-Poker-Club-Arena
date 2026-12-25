# Notification Producer Audit (December 11, 2026)

Lane L1 of the December 11 notification hardening swarm. Scope: every producer
of in-app notifications (`public.notifications`) and push intents
(`public.push_outbox`) in Club Arena (SQL in production and in
`supabase/migrations`, engine server code) and World Hub (`pages/api`,
`src/lib`), except club join notices (lane L3) and messenger sends (fixed by
#13109). Every production figure below came from read-only `SELECT` queries on
December 11, 2026. Nothing was written to production and nothing was sent to
a player.

## The two flaws

- **A.** The notice is written outside the transaction of the action that
  causes it, or inside it but with its failure swallowed, so a failure, a
  timeout or a retry loses it and nothing durable records that a notice was
  owed.
- **B.** An unrelated flag or cached result is read as proof that a notice
  was delivered.

## How the inventory was built

1. Live functions: `pg_proc` where `prosrc` mentions `notifications` or
   `push_outbox` (131 functions in `public` and `smarter_private`), plus every
   non-internal trigger whose function writes either table (68 triggers).
2. Each function writing a notice was classified by how its insert relates to
   the causing transaction and whether an exception handler swallows it.
3. App code: every `from('notifications').insert` and `from('push_outbox')`
   insert in Club Arena `server/src`, `src` and World Hub `pages/api`,
   `src/lib`.
4. Real loss: events versus notices over 14 days (30 for jackpots and tickets).
   A notice a player deleted is not a loss: each event with no notice row was
   checked for its push_outbox row created in the same transaction.

## Measured loss, 14 days

| Producer | Events | With notice | Missing | Explanation of missing |
| --- | --- | --- | --- | --- |
| Tournament cash, place | 9,449 | 9,445 | 4 | All 4 have their tournament_cash push_outbox row; the player deleted the notice |
| Tournament cash, satellite remainder | 311 | 311 | 0 | |
| Tournament cash, bubble protection | 2 | 2 | 0 | |
| Satellite seat award | 3,885 | 432 | 3,453 | All before the trigger existed (installed December 9); 100% since |
| Ticket received | 6 since install | 0 | 6 | All 6 issued before the trigger installed at the 04:00 window today |
| Achievement unlocked | 71 | 68 | 3 | All 3 have their achievement push_outbox row; deleted by the player |
| Bad beat jackpot (30 days) | 152 recipients | 152 | 0 | |
| Friend request (60 days) | 1,976 | 1,976 from the trigger | 0 | The client duplicate insert never succeeds (RLS) |
| Weekly rakeback notice rounds | 27 | 27 prepared | 0 | |

No player was measured as missed. The fixed producers below are structural:
the loss path is certain on any notice insert failure, and nothing would ever
have shown it.

## Inventory and classification

Fixed in this PR (migration `20261211142826`), ranked by player impact:

| Rank | Producer | Kind | Flaw | Where |
| --- | --- | --- | --- | --- |
| 1 | `trg_ca_notify_tournament_cash` | Tournament prize, bubble, satellite cash | A (swallowed with RAISE WARNING only) | trigger on `tournament_obligations` |
| 2 | `trg_ca_notify_satellite_seat_award` | Satellite seat or seat ticket | A | trigger on `tournament_satellite_awards` |
| 3 | `fn_ca_ticket_tells_its_holder` | Ticket received | A | trigger on `tournament_tickets` |
| 4 | `fn_cashier_cancel_ticket_with_reason` | Ticket taken back | A and B (the kept reason row gated the notice, so a replay after a failed notice never told the holder) | RPC |
| 5 | `fn_notify_achievement_unlocked` | Achievement and its Diamonds | A | trigger on `training_user_achievements` |

The repair, the same shape as the club join fix: the notice keeps a stable id
(`smarter_private.notification_producer_id(producer, event_key)`); a failed or
silently dropped notice writes a failed receipt in
`smarter_private.notification_producer_receipts` holding the full owed notice,
in the same transaction as the money, plus one fleet-addressed Production
Alerts event (source `notification-producers`). `fn_notification_producer_redeliver`
is the explicit operator delivery of one receipt after its cause is fixed;
nothing schedules it. The success path writes nothing extra.

Classified OK by structure (the notice insert runs inside the causing
function or trigger with no handler that swallows its failure, so the action
and its notice commit or fail together, and no unrelated flag gates it). These
were screened from their live bodies, not each proven by a test:

`fn_notify_friend_request`, `fn_notify_friend_accepted`, `fn_notify_post_comment`,
`fn_notify_post_like`, `fn_notify_post_share`, `fn_notify_interaction_share`,
`fn_notify_mention`, `fn_notify_new_follow`, `fn_notify_credit_request`,
`fn_notify_agent_on_cashout`, `fn_notify_video_library_channel_upload`,
`trg_fn_live_invite_notification`, `fn_offer_open_seat` (waitlist seat),
`fn_ca_promo_emit_notice` and its grant/profit/override/refund wrappers (milestone
receipt and notice in one transaction), `fn_diamond_spin_settle_day`,
`fn_wheel_finance_prize`, `send_vip_gift_atomic`, `settle_vip_gift_atomic`,
`fn_send_game_invite`, `fn_deliver_accounting_invoice`, `fn_send_invoice_reminders`,
`fn_union_dispute_invoice`, `fn_admin_remove_chips_core_20261004`,
`smarter_private.weekly_payout_finalize`, `smarter_private.weekly_close_post`,
`smarter_private.queue_weekly_rakeback_notice_round` (durable queue row in the
receipt transaction), `fn_ca_commerce_notice` (durable due notice),
`fn_club_notice_board`, `fn_raise_notification`, `pnm_follow_alert_send`,
`fn_notify_my_diamond_cash_session_recap`, `fn_notify_guarantee_bank_short`,
`fn_ca_weekly_revenue_digest`, `fn_ca_break_scorecard_push`,
`enqueue_daily_mission_reset_notifications`, `trivia_dispatch_nightly_reminders_v1`,
`fn_bbj_notify_thresholds` (a failed fan-out rolls back its crossing row, so
the threshold stays armed and its own scheduled run tries again).

Messenger callers of the six-argument `fn_send_message_once` (lead request):

| Caller (live body) | Decision |
| --- | --- |
| `smarter_private.deliver_satellite_award_message` | Stays silent by design. Every delivery kind it receipts already has its own in-transaction notice and push: seat and ticket from `trg_ca_notify_satellite_seat_award`, remainder and cash from `trg_ca_notify_tournament_cash` (both hardened here). Routing the message through the seven-argument intent would push the same award twice. |
| `smarter_private.reliability_owner_money_summary` | OK. Owner-only; the message, the summary receipt and the push_outbox row are written in one transaction; a refused push is recorded on `reliability_notifications.push_state`/`push_detail`, never lost. |
| `smarter_private.reliability_deliver_notifications` (engine alarm path of 20261209210651) | No longer a caller: the live body (20261210073140) sends nothing itself and delegates to the money summary. |

The six-argument function is unchanged and still granted.

## Remaining, ranked, with the exact next step

1. **Engine bad beat jackpot notice** (`server/src/services/supabase/bbj.ts`,
   `processBBJPayout`, insert at about line 897): flaw A. The payout RPC
   commits, then the engine inserts the notices in a separate request and only
   reports a failure. 0 of 152 recipients missed in 30 days. Next step: write
   each recipient's notice from `bbj_payout_recipients` and the unpaid-share
   rows inside the payout RPC's own transaction under
   `notification_producer_id('bbj', payout_id || ':' || user_id)`, then remove
   the engine insert in the same engine release. Needs an engine cutover.
2. **World Hub `src/lib/club-arena/notify.js`** (`notifyUser`,
   `notifyClubAdmins`, `notifyAgent`, `notifyClubMembers`): flaw A (separate
   request after the RPC commits, failures only logged) and flaw B (rows are
   stamped `_push: 'inline'`, which tells the database mirror the push was
   already decided, before the inline push call has happened; a failed
   `/api/notifications/send` call therefore leaves no push intent). Callers:
   `rakeback.js`, `settle-period.js`, `distribute-promo.js`,
   `clawback-chips.js` (retired, answers 410), `mint-chips.js`,
   `join-club.js` (lane L3). Measured volume in 30 days: 0 rows of every type
   they write. Next step: drop the `_push: 'inline'` stamp and the inline send
   so the database mirror owns the push, then move each surviving notice into
   its RPC.
3. **World Hub `pages/api/club-arena/leave-club.js`**: flaw A, owner and agent
   `club_member_left` notices after the cash-out; 0 in 30 days.
4. **`fn_emit_home_notification`** (Commander home games: created, cancelled,
   RSVP, member status, posts): flaw A, swallowed with RAISE WARNING. Social,
   no money. Next step: route through `smarter_private.notification_producer_failed`.
5. **`smarter_private.union_statements_issued_notice`**,
   **`fn_deliver_agent_weekly_statements`**, **`smarter_private.deliver_monthly_club_pnl`**,
   **`fn_midway_weekly_horse_promo_due`**, **`fn_notify_overdue_cashouts`**:
   operator-facing statements and reminders whose notice step swallows
   errors. Next step: same helper, one producer name each.
6. **`fn_emit_claim_notification`** (venue claim approved/rejected): flaw A,
   swallowed. Next step: same helper.
7. **World Hub social and media routes** (`share-to-feed.js`,
   `notifications/live-notify.js`, `live/schedule.js`, `cron/live-reminders.js`,
   `news/magazine.js`, `news/digest.js`, `notifications/follow.js`,
   `public/home-games/*`, `src/lib/notify.js`, `src/lib/store/vipLifecycleNotices.mjs`):
   flaw A by construction (notice written by a separate request after the
   action). Social, news and reminders, not money. Not read line by line today.
8. **Club Arena `src/components/social/FriendListPanel.tsx`** client
   `friend_request` insert: dead duplicate of the database trigger; it is
   refused by RLS every time (0 of 1,976 rows in 60 days). Next step: delete it.
9. **Generic push mirror cap** (`fn_mirror_notification_to_push_outbox`
   drops a push when a recipient already has 20 pending): owned by lane L2.

## Verification

- `tests/unit/notificationProducerReceipts.pg.test.ts` installs the five
  producers with their exact live bodies (md5 of `prosrc` equal to
  production), refuses the migration when a body changed, installs it twice,
  and runs `tests/unit/fixtures/notification-producer-receipts-cases.sql`:
  11 cases, including a raised failure and a silent BEFORE-trigger drop for
  each producer kind, a receipt that itself cannot be written (the payment
  still commits), a take-back replay, delivery, replay of delivery, and
  privileges. Passes on PostgreSQL 16 locally.
