# An alert outlives the process that raised it (2026-12-25)

**OpponentHudDrift (448614), open since 2026-11-24.** Two faults.

1. The hand. When a table changes hands between leases, the new owner commits
   the hand the old one retained (`financial_handoff`). Lifetime profiles and
   the player HUD were fed only by `logHandHistory` and the Lightning
   settlement, so that hand was stored and in nobody's profile. On 2026-12-23
   the difference in No Limit was exactly 18 of 492,472 dealt seats: two
   nine-player tournament hands (`e9eb5f8c`, `1d1bfb21`), retained at 22:13 and
   committed at 22:14 Chicago. All three days since 2026-11-24 with a
   handed-off hand drifted (2026-12-01, 2026-12-18, 2026-12-23).
   `learnHandedOffHand` now gives both stores the stored row, once. 2026-11-29,
   2026-12-08, 2026-12-11 and 2026-12-20 also drifted, with no handed-off hand;
   their day lists are gone, so that cause is not established.
2. The alert. `OpponentHudStore` resolved only what its own memory had raised.
   The engine restarts eight times a day; the alert journal does not. After a
   restart a clean night sent no resolve, and the journal dropped every new
   raise because the alert was still open, so seven drifting days since then
   were never named and no clean one closed it.

**WaitlistDeliverySlaDegraded and CashWaitlistStuckOverThreshold** had the
second fault too. All three now ask the journal (`engineAlertIsOpen`) instead of
a flag in memory. The waitlist alert itself is still true today: the median
offer reaches the screen in 4.7 s against a limit of 3 s.

**HorseFleetThroughputBaselineWarming** fired two to four times a day with no
policy change. An engine cutover leaves the policy unreadable for one scrape,
and the 30-minute stability window then starts again; and from 04:30 to 09:35
Chicago Lightning is closed, so there is no history to warm. It now needs
Lightning to be dealing and 45 minutes. A changed definition still fires.

Tests: `waitlistDeliveryAlert.test.ts`, `OpponentHudStore.test.ts`,
`handHistory.test.ts`, `tests/monitoring/fleet-relative-throughput.test.yml`.
