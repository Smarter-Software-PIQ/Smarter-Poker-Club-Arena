---
group: Process Defects Found On The Way
options: []
kind: process
guards: [server/src/services/aHudReadIsTimedFromWhenItIsSent.law.test.ts]
---

### Opponent HUD Reads Expired In The Engine's Own Queue After Every Cutover (alert 466430)

- Symptom: `OpponentHudLoadFailing` fired five to six minutes past the hour after most engine cutovers from 2026-12-29 (153 to 599 failed loads each), resolved itself five minutes later and was filed as informational each time. After the 07:00Z cutover on 2026-12-31, 198 profiles took 5 to 15 seconds to be ready.
- Why and how: `OpponentHudStore.load` started its two-second limit when a read was asked for. The read then waited in the service database lane (8 at a time, 4 while another source waits). Every table asks for its seats as the break ends, so most of the burst ran out its limit before it was sent, and the retries joined the same crowd. At 07:05Z the store gave up 153 reads; the gateway received 213, answered every one with 200, and the slowest took 615 ms.
- Fix: the store sends at most `HUD_SEAT_LOADS_IN_FLIGHT` (8) seat loads at once. The rest wait in the store with no clock running, and another event for a waiting player joins his load. The two-second limit is unchanged and now measures the read.
- Guard: the law test replays 300 tables through the real lane. Before the fix it gives up 172 reads; after it, none.
- Gap (open): the bound is proven on a model of the database. The first release that carries it must be read from `opponent_hud_load_timeout`, `opponent_hud_load_waited_seen` and `opponent_hud_ready_sit_ms_*` in the flush receipts.
