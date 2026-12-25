# 2026-12-20: the client asks at its own pace, not at the pace of events

Audit of every Club Arena client request (`src/**`) made on a timer, per item,
per keystroke or on a realtime event, against what the target accepts. Two
real over-cap cases were found and fixed at the cause; both are pinned by
`tests/client-request-pace.law.test.ts`.

## What a person saw

1. In the floating messenger, during a lively group conversation: "Too many
   requests" in the inbox and in the open chat, and "Read Status Is Busy Right
   Now. It Will Save Shortly", while they had touched nothing.
2. With four tables open and quick hands: HUD plates that stopped refreshing
   and a HUD popup that would not open (the engine answered 429 to everything
   for the rest of its minute; the client shows nothing for that answer).

## Cause

The request rate was the EVENT rate, and the routes count per session per
minute.

Messenger dock (World Hub counts 120 reads and 30 writes a minute per session
per route). For every incoming message the dock sent:

| request | sent by | per message |
| --- | --- | --- |
| `POST /api/messenger/get-conversations` (resolve) | `MessengerDock.jsx` realtime handler | 1 |
| `POST /api/messenger/get-conversations` (list) | same handler | 1 |
| `POST /api/messenger/get-conversations` (list) | the chat's `onRead` after its read receipt | 1 |
| `POST /api/messenger/get-conversations` (list) | the dock hearing its OWN `refresh_unread` notice | 1 |
| `POST /api/messenger/get-messages` | `MessengerChat.jsx` realtime handler (50 ms debounce) | 1 |
| `POST /api/messenger/mark-read` | `markVisible` on every change of the message list | 1 |

So 30 messages a minute in open conversations meant 120 inbox reads and 30
read receipts: exactly the caps, before the person did anything. A return to
the tab with unread in N conversations sent N resolves at once. A refused read
receipt was sent again 0.8 s and 2.5 s later, inside the minute that had
refused it, and each refused retry counted against the next minute.

HUD (the engine counts 60 requests in 60 s per viewer across `/hud/table`,
`/hud/player` and `/hud/me`). The client spaced table reads 3 s apart PER
TABLE. Four tables (`MAX_TABLES`) of quick hands could each ask every 3 s: 80
a minute.

## How it got in

Each piece was reasonable alone. The dock handlers were written one event at
a time ("a message arrived: refresh the list"), the echo came from
`broadcastSync` opening a fresh channel object per send (the same mechanism
fixed for the continuity channel earlier the same day), and the read-receipt
retry was written for network failures and then had 429 added to its list.
The HUD gap was sized for one table, and the engine's comment assumed "a
player at four tables asking once a hand", not once per seat change and hand
at the gap.

## Fix

- `src/lib/requestPacer.mjs`: one pacer. One request per key at a time, never
  two starts for a key closer than its gap, the burst in between becomes one
  trailing request with the newest work, at most N starts per minute across
  every key, and nothing starts inside a refused window (`pauseFor`).
- `src/components/messenger/dock/dockRequestPacing.mjs`: every number, each
  at most half of World Hub's cap for its route (the other half is for the
  person's own clicks and for World Hub's messenger in the same session).
- `dockInboxSync.mjs`: every automatic inbox request goes through the pacer
  (40 a minute, 3 s per key); the dock no longer answers its own "unread
  changed" notice; a 429 on an automatic read shows nothing and is read again
  after the Retry-After.
- `dockChatPacing.mjs` and `MessengerChat.jsx`: re-reads of an open chat (60 a
  minute across chats, 1.5 s per chat, first one after 50 ms as before) and
  read receipts (15 a minute across chats, 4 s per chat; a receipt is "read
  through message X", so the newest one covers the rest). A refused receipt
  is no longer retried inside the refused minute (`messengerReadRetry.mjs`).
- `PlayerHudService.ts`: automatic table reads of every table together stop
  at 40 requests in any minute, counting popup and own-numbers reads; the
  per-table 3 s gap is unchanged; after a 429 nothing automatic is asked for
  a minute.

A person's own click (opening a chat, paging back, a HUD popup) is never
delayed. Nothing at the table, in a hand, in an animation or in a turn timer
changed.

## Audit table

Worst case for ONE player; "x4" means four tables open (`MAX_TABLES = 4`).
World Hub caps are per session per route per minute (`src/lib/apiRateLimit.js`
and `src/lib/poker-engine/RateLimiter.js` in the World Hub repository, read at
`origin/main` on 2026-12-20).

### World Hub API routes

| caller | target | pace (worst case) | cap | verdict |
| --- | --- | --- | --- | --- |
| `components/messenger/dock/MessengerDock.jsx` realtime, notice, `onRead` | `messenger/get-conversations` | was 4 per incoming message, N at once on catch-up; now at most 40/min | 120 | OVER, fixed |
| `components/messenger/dock/MessengerChat.jsx` realtime, tab return | `messenger/get-messages` | was 1 per incoming row per open chat; now at most 60/min | 120 | OVER (several busy chats), fixed |
| `components/messenger/dock/MessengerChat.jsx` `markVisible` | `messenger/mark-read` | was 1 per incoming message plus 2 retries inside a refused minute; now at most 15/min | 30 | OVER, fixed |
| `components/messenger/dock/*` continuity | `messenger/continuity`, `send-message` | fixed earlier (`messenger-dock-sync-is-quiet` law) | computed | ok |
| `stores/useHeaderDataStore.ts:276` (60 s timer, focus, realtime, 1.2 s debounce) | `user/get-header-stats` | 1/min idle, at most 50/min in a message burst | 120 | ok |
| `trivia/triviaLiveBannerModel.ts:551,592` | `trivia/nightly/schedule`, `my-run` | 1/min idle, 3/min in a live round | none found | ok |
| `pages/MarketplacePage.tsx:708` | `store/checkout-status` | 5 reads over 24 s, then stops | 120 | ok |
| `components/navigation/NotificationDropdown.tsx:325` | `notifications/feed` | once per account load | none found | ok |
| `pages/NotificationsPage.tsx:738` | `notifications/feed` | single flight; load, tab return, after own write | none found | ok |
| `pages/NotificationsPage.tsx:909-918`, `NotificationDropdown.tsx:519-610` | `notifications/mark-read`, `poker/notifications` | per tap | 30 | ok |
| `components/notifications/PushSubscriptionSync.tsx` | `push/subscribe` | once an hour | 10 | ok |
| `utils/reportClientCrash.ts:39` | `client-crash` | once per caught render crash | 20 | ok |
| `lib/publicReplayAvatar.ts:15` | `profile/public` | one per player of a shared hand (at most 10 per replay) | 120 | ok |
| `pages/marketplace/PurchaseLedger.tsx:130` | `club-arena/shop-purchases` | one per 300 ms pause in typing | 60 | ok |
| `pages/MarketplacePage.tsx:223` | `club-arena/marketplace-items` | load and after own purchase | 30 | ok |
| `services/clubArenaApi.ts`, `UnionApiService.ts`, `marketplaceShared.ts`, `SavedHandsService.ts`, `WalletService.ts`, `TOSGuard.tsx`, `SpinActivationService.ts`, `PlayerWalletPage.tsx`, `SettingsPage.tsx` | `club-arena/*`, `store/*`, `vip/*`, `rewards/*`, `poker/saved-hands`, `auth/delete-account` | per click | 3 to 120 | ok |

### Engine HTTP and sockets

| caller | target | pace (worst case) | cap | verdict |
| --- | --- | --- | --- | --- |
| `services/playerHud/PlayerHudService.ts` table store | `/hud/table` | was 20/min per table, 80/min x4; now at most 40/min together | 60 per viewer, three routes together | OVER, fixed |
| `components/hud/HudPlayerSheet.tsx:126`, `HudMyStats.tsx:62` | `/hud/player`, `/hud/me` | per tap, cached | same 60 | ok |
| `services/GameServerAPI.ts` `submitAction` | `/action` | per click; a 429 is retried after 300 ms and 450 ms | one per 250 ms per table | ok (the retry waits longer than the window) |
| `pages/TablePage.tsx:5256` | `/heartbeat` | 12/min per table, 48/min x4 | none | ok |
| `pages/TablePage.tsx:28133` seat-first reconnect | engine socket upgrade | 20 attempts in 30 s for one table that just dealt | 60 attempts/min per account | ok for one or two such tables; three seat-first tables dealing in the same 30 s would reach 60 (not changed: table start timing) |
| `services/EngineStateClient.ts`, `EngineSocketMux.ts` watchdogs | local checks, reconnect ladder with back-off | 6/min checks | 60 attempts/min | ok |

### Supabase direct (no application cap; listed when faster than every 2 s or one request per row)

| caller | target | pace | verdict |
| --- | --- | --- | --- |
| `pages/DiamondCrashPage.tsx:604` | rpc `fn_crash_settle` | every 320 ms plus latency while a round is open (about 120 to 180/min); 2 s during a break; an error retries at the same 320 ms | noted, not changed: it is the game's own clock read |
| `services/queuedCashoutWatcher.ts:173` | `table_seats` read | 1 s for the fast window, then 3 s, bounded | noted |
| `pages/TablePage.tsx:2485` | chest offer read | every 700 ms, 20 times, then stops | noted |
| `hooks/useServerCashSessionProfit.ts:148` | rpc retry | 1 s, bounded retries | noted |
| `services/headsUpRematch.ts`, `lightning/useLightningAnchorHandoff.ts`, `lightning/lightningBustRebuy.ts` | short waits | 1.5 s, bounded or backing off | noted |
| `components/session/SessionSummaryHost.tsx:452` | cash-out receipt | 3 s while a cash-out is pending | ok |
| lobby, club home, tournaments, cashier, presence (`useCashGameLobby`, `ClubHomePage` 20 s, `GameLobbyPanel` 15 s, `TournamentLobbyPage` 20 s, `TournamentPage` 15 to 30 s, `bbjPoolFeed` 10 s, `tableWarmup` 15 s, `usePresenceHeartbeat` 15 s, `presenceHeartbeat` 120 s, `useHeaderDataStore` counts with 1.2 s debounce) | PostgREST | 2 to 6/min each, hidden tabs skip | ok |

## Not changed, for the lead

- No World Hub cap needs raising for Club Arena after this change.
- `DiamondCrashPage` polls Supabase about three times a second during a round
  and retries an error at the same pace. It has no application cap and is the
  game's clock, so it was left alone; a back-off on consecutive errors would be
  the change if the database ever shows it.
- The seat-first reconnect burst (third row of the engine table) is within the
  account cap for the cases that happen today.
