# Frozen PLO4 tables: fix audit and hardening (January 1, 2027)

Owner orders: December 31, 2026 and January 1, 2027 ("go back through each one, figure out why it broke and how, then harden each and every one"). The lane began with a false "Tournament Is Frozen" page about finished PLO4 heads-up games.

## Method

- **Owning source.** Every fix sits in the function, engine file or script that owns the behaviour.
- **Undo test.** A checker that wrote none of the December 31 fixes undid each one in a scratch copy and ran its tests (`~/ca-agent-trees/regression-audit-tmp`: `undo_code.log`, `undo2.log`, `run_db.log`, `run_db2.log`). A fix whose test stayed green was given a better test.
- **Class.** The same fault was then looked for everywhere else.

## Engine and client

| Fix                                                                              | Why it broke                                                                       | Undone, its tests                                     | Same fault elsewhere                                                 |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| #15394, #15402 finished events never page as frozen                              | The gauge kept its last number after the event ended                               | 3 and 4 fail                                          | 24 more alert rules had it: #15634 gives each an age limit           |
| #15406 a watchdog never pages about an ended episode                             | The page was not tied to the episode still being open                              | 5 fail                                                | none found                                                           |
| #15412 stopped tables of a finished event are not stalled                        | The stall list did not ask whether the event had ended                             | 3 fail                                                | none found                                                           |
| #15469, #15620, #15489, #15490 a refused or lost table close never holds a table | One refused cash-out was retried before every hand, about 3 seconds each           | 9 and 1 fail (#15469)                                 | The lost answer had the same effect: #15620, then #15489 with #15490 |
| #15471 a knockout pause ends within 7.5 minutes                                  | The first version (#15384) had no limit; the sweep then rebuilt every parked table | Reviewed on its own head, not in the undo run         | #15384 closed                                                        |
| #15472 private game waiting page                                                 | A slow device asked for its Lightning cards twice                                  | 2 fail                                                | none found                                                           |
| #15690, #15691 less work for the one dealing thread                              | 98 to 99% busy on December 31, 8:35 to 9:30 PM                                     | New laws: 4 of 6 cases of #15691 fail on the old code | Saving at prime time not yet measured                                |

## Database

| Fix                                                                                         | Why it broke                                                       | Undone by a later migration                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #15397, #15473 owner page route: finished games silent, limit per game, trial before paging | One limit covered every tournament, and no normal state was tested | caught with both rules undone (20 cases); the finished-tournament read alone passes                                                                                                                                                                                                |
| #15322 private match can be closed                                                          | The close wrote the status itself and the guard refused it         | wording only, then #15633 runs it                                                                                                                                                                                                                                                  |
| #15366 a private Spin is not an unfilled board                                              | The alarm counted seats Horses may not take                        | unnoticed when its words were kept, then #15633                                                                                                                                                                                                                                    |
| #15392 a frozen large tournament is seen                                                    | The stall watch read a wait as a break                             | word search only, then #15633                                                                                                                                                                                                                                                      |
| #15460 a second copy of a saved hand does not deadlock                                      | Its mark and the follow-up work took locks in opposite order       | caught (3 cases)                                                                                                                                                                                                                                                                   |
| #15468, #15527 slow-hand alert needs enough slow hands                                      | It judged a quiet floor by two hands                               | #15527 unnoticed, then #15633                                                                                                                                                                                                                                                      |
| #15470 a refused private close is heard                                                     | Nothing watched for it                                             | unnoticed, then #15633                                                                                                                                                                                                                                                             |
| #15454 a burn reads the running supply                                                      | It added up the whole register each time                           | unnoticed, then #15633; six more writers had it (#15653), compared hourly since #15671. Four others still add it up: `fn_poker_diamond_tournament_settle_fee`, `fn_poker_diamond_tournament_settle_overlay`, `diamond_tournament_abort_refunds`, `fn_ca_diamond_born_with_balance` |
| #15371, #15415, #15448, #15275                                                              | See each pull request                                              | unnoticed, then #15633                                                                                                                                                                                                                                                             |
| #15289, #15295, #15293, #15341, #15404, #15480                                              | See each pull request                                              | caught                                                                                                                                                                                                                                                                             |
| #15632 an alert never holds up its writer                                                   | A page took locks inside the write that raised it                  | own PostgreSQL test shows the deadlock on the old bodies                                                                                                                                                                                                                           |

**The class behind nine of them:** a proof installed the one migration that made the fix, so a later migration that dropped it stayed green. `tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts` now runs the proofs on the function every migration leaves.

## Second undo audit (January 1, by a checker that wrote none of the fixes)

Evidence: branch `bookmark/frozen-tables-audit-2027-01-01`. #15757 closes every gap it names except #15685's, whose cases follow in their own change.

| Fix                                                                                                                                | Undone, its tests                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #15599 chips follow the Diamonds that paid                                                                                         | Gap: 13 of 14 undos unnoticed. Now all 24 functions in use are caught. Its random play could also fail by chance; the model was wrong and the server right |
| #15489 withdrawing a close, #15628 app VIP month, #15631 closed match and club retirement, #15644 private match ends with its game | Gaps, now caught                                                                                                                                           |
| #15632, #15656 alerts never hold up their writer                                                                                   | Six functions were gaps, now caught                                                                                                                        |
| #15671 supply comparison, #15677 `fn_spin_owner_command`, #15629 rounding                                                          | One gap each, now caught                                                                                                                                   |
| #15471, #15490, #15620, #15653, #15660, #15683, #15690, #15691, #15695, #15696, #15701                                             | Caught                                                                                                                                                     |
| #15685 a club can become empty                                                                                                     | Caught; six guards had no case of their own                                                                                                                |

Every production function that lowers a Diamond wallet was read. Two failed: the stream gift (#15725) and the burn (#15660).

## January 1 follow-ups

| Item                               | Why                                                                                                                                                                                                                                                                               | Guard                                                                                                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #15701 iPhone tap proof            | The test stopped listening for a click after 3 seconds; on a slow machine the late click pressed the button for real                                                                                                                                                              | The page hears no click until every tap is answered; 10 of 10 in WebKit with every core busy. Live at 11:04 AM: 13 of 13 steps on production as an iPhone (run 53170303211) |
| #15677 club joins a union empty    | Six stores were not counted                                                                                                                                                                                                                                                       | Laws on production's own functions. CI then found the refund-promise law lacked the Spins pool table; added                                                                 |
| The Mac's disk reached 97%         | The December 27 pre-push rewrite (#14771) dropped the only line that ran the disk warning                                                                                                                                                                                         | #15722: the warning is back and a test runs the hook                                                                                                                        |
| World Hub #5424 offerwall reversal | It lowered the wallet and not the purchased pack                                                                                                                                                                                                                                  | Installed 10:06 AM as 20270101160604; 4 of 4 on PostgreSQL                                                                                                                  |
| World Hub #5429 union refusal      | The refusal named one thing to empty at a time, and only after the club had closed its tables                                                                                                                                                                                     | 7 of 7 tests; the refusal lists everything before tables close                                                                                                              |
| 10:00 AM cutover refused           | One database file, 20270101090559, was installed after the 7:12 AM certificate (Backup run 53143391839) and is not classed as harmless to the engine. Recomputing both fingerprints with and without each file shows it alone forced the refusal. The 7:00 AM engine kept running | The refusal is the guard. The gap between what the selector and the cutover compare is being closed in its own change                                                       |
| 10:46 AM certification lost        | #15706 (10:07 AM) closed one of the exclusions listed by `aSatelliteExclusionReadsTheEventsOwnStatement.law.test.ts` and the list kept its name, so prequalification failed on every later commit                                                                                 | #15721 removes the entry. Why the pull request's own checks did not show it is being closed in its own change                                                               |
| Stream gift of purchased Diamonds  | `send_stream_gift` asks what may be given before it locks the player, and never lowers the purchased packs. Two gifts at the same moment both pass. Proved on a scratch database; production has no stream gifts, so nobody was affected                                          | #15725: every question is asked after both wallets are locked, and the packs are lowered. 12 of 12 with two sessions; 4 fail with the old body put back                     |

## January 1 afternoon

- **1:00 PM engine update sealed** at 1:01:44 PM (ef29a83893, holds #15690 and #15691). Break 1:00:00 to 1:05:00. All 7 running tournaments dealt again. Its dispatch waited behind 194 queued runs and left at 12:39:56, ten minutes before its limit.
- **24 hours to 1:10 PM:** no frozen-tournament message, every finished or cancelled MTT, Sit & Go and Spin escrow at zero, no real player has closed a private game yet.
- **Installed and read back by md5 at 1:09 PM:** 20270101073551 (#15660), 20270101091458 (#15685), 20270101115632 (#15696). #15656 (20270101062111) at 11:06 AM. The Empty Club Bank panel is in the published client since 1:27 PM (4c6495c529).
- **Lightning table 6323d4ec** closed at 1:05:00 by the hourly limit on Horse-only tables, not by the update.

| Found by the freeze rehearsal                                                                | Why                                                                                                                           | State                                                                                                                                         |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A knockout that cannot be saved never starts the engine's own warning or its announced pause | The bust stage reset its one clock at the end of every pass, also when nothing was recorded, and gave the restart budget back | #15768, live since 7:00 PM. Rehearsal: noticed in 42 s, three hand-offs, one pause of 7.5 minutes, one message, exact order, prizes and chips |
| A tournament table with no dealer was in no number at all                                    | Nothing counted it                                                                                                            | #15781, carried by #15787, live since 7:00 PM                                                                                                 |
| One table whose hand cannot be saved stops every table for about two minutes                 | The whole event is handed on                                                                                                  | #15787, live since 7:00 PM. Only that table waits. Other tables: 6 s at most in the rehearsal, 118 s on the morning engine                    |

| Found in the release route                   | Why                                                                                          | State                  |
| -------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| A broken test merged green (#15706)          | The test lists its own folder, which the selection could not see                             | #15739, merged         |
| The finished run waited behind the draft run | One concurrency group since December 30                                                      | #15730, merged         |
| 4:00 PM could not take #15768                | #15748 merged at 1:24:44 PM, its install waited 437 s for a machine and missed the 1:30 hold | #15782, merged 7:10 PM |

## January 1 evening

- **7:00 PM engine update sealed** (35d2bc2e7b). Break 7:00:00 to 7:05:00, 60 tables resumed. It holds #15768, #15787, #15809 and #15733. No live freeze has tested them yet; the rehearsals did.
- **December 26, 9:31 PM** was the unsaved hand fault: 19 tables of several events were ended. It was not an add-on break.

| Found                                                   | Why                                                                                                                                             | What keeps it fixed                                                                                                                                                             |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #15787 opened the restart gate late at a break          | A table kept waiting for its save until the last hand was called. The gate opened 24 s after the hour; a cutover has 15                         | #15809: it lets go three minutes before a scheduled call. Rehearsed: open at the hour. An owner window is not covered                                                           |
| 4:00 PM cutover refused a good build (a0e7f6d730)       | The cutover has only a digest and guessed which harmless files to leave out. Nine had installed since the copy, two numbered below ones it held | #15733 makes the selector ask the cutover's question. #15808 puts a second digest, without harmless files, in the certificate, so nothing is guessed. Laws run on the real case |
| One freeze could send several messages                  | Each alert name was limited alone                                                                                                               | #15778 (20270101193211)                                                                                                                                                         |
| The blocked settlement message could not name its table | The table watch excuses a silent table for four minutes and the message goes out after about a hundred seconds                                  | #15789 (20270101200926). A quiet table in another club never silences the message                                                                                               |
| Money alerts were sent on one reading                   | Of five since December 15, one was real                                                                                                         | #15732 (20270101170500): read again after 30 or 45 s, unless 1,000 or more is missing                                                                                           |
| The Monday close was judged before it had finished      | The check read a close still running                                                                                                            | #15775 (20270101185500, 190500, 191500)                                                                                                                                         |
| People who cannot get in was told to nobody at once     | The page list knew none of the three checks                                                                                                     | #15790 (20270101193000, 20270101213000) and World Hub #5471                                                                                                                     |

**The freeze rehearsal** (#15754) runs its five cases on GitHub. Not covered: a `pg_cron` job or a superuser session that holds a row through the end of a break. The sentinel of December 23 ends every other holder that the game waits for, after about 15 s.

## Late hands, 8:30 to 9:30 PM

Read from `ca_hand_gap_watch_history` (graded hands, 250 ms budget) and the engine's Prometheus. The serving engine was 35d2bc2e7b, which holds #15690 and #15691.

| Hour                | December 30 | December 31 | January 1 |
| ------------------- | ----------- | ----------- | --------- |
| Tournament hands    | 6,529       | 7,430       | 5,858     |
| Late                | 12.0%       | 16.8%       | 2.1%      |
| Cash hands          | 696         | 921         | 933       |
| Late                | 18.4%       | 20.5%       | 2.1%      |
| Longest delay       | not kept    | 13.3 s      | 4.1 s     |
| Active tables, mean | not read    | 127         | 94        |
| Loop delay p95      | not read    | 121 ms      | 43 ms     |

January 1 had about a quarter fewer tables, so the same load is compared too, by hands in a five minute window:

| Hands in 5 minutes | December 30 and 31 late | January 1 after 7:05 PM late |
| ------------------ | ----------------------- | ---------------------------- |
| 450 to 549         | 2.3% (37 windows)       | 0.7% (7 windows)             |
| 550 to 649         | 6.8% (13 windows)       | 2.4% (7 windows)             |
| 650 and more       | 11.7% (23 windows)      | 1.9% (3 windows)             |

- The dealing thread was 54% busy over 20 seconds at 9:37 PM with about 80 tables. That is one short reading, not the hour. On December 31 it was 98 to 99%.
- One cash hand was 46 s late at 7:28 PM, hand 64130586 on the NLH 0.25/0.50 Lightning Games Feeder. The player had disconnected (the turn and river were checked for him), so the heads-up table waited. No other delay since 7:05 PM was over 4.2 s.
- Not shown: an evening with 127 or more tables on this engine. Three busy windows are few.

## Splitting cash and tournament tables: designed, not built

**Decision: not now.** The split was for an engine with no room left. Tonight it had room, and late hands fell by about eight times. A second process brings a second way for tables to stop.

**Build it when** either holds on two evenings in one week, 8:30 to 9:30 PM: more than 5% of hands late, or the dealing thread over 85% busy for ten minutes.

**The design**

1. Two processes of the same certified image on engine-01, `cash` and `tournament`. The host has 8 cores and each process has one dealing thread.
2. Ownership is by the lease rows that already decide who may deal. `docs/ENGINE-ROLLING-HANDOFF.md` built that protocol, its second boot role and the client relay, behind a flag that is off. The split is that protocol with a fixed rule, a table with a `tournament_id` belongs to `tournament`, instead of old to new.
3. Leadership is one row today (`claim_engine_leadership`). It becomes one row for each role. Work that is nobody's table (schedules, Horse fleet, payouts, sweeps) stays with one named role, so nothing runs twice.
4. The client keeps one address. The relay sends each table to its owner.
5. The equity and Horse decision workers are divided, not doubled: they use most of the other cores.
6. The database lanes are divided the same way, so the two together ask for no more than one does now.
7. Breaks, drain, freeze, certificate, cutover and rollback cover both processes as one release. Either both are replaced or neither is.

**Before it may ship:** the five freeze rehearsals pass with both processes, each process is killed while the other deals, and a 1,242 player load check is no slower than the single engine.

## January 2, 4:20 AM

- **The waiting Spins pool comes home:** 20270101101659 installed in the 4:00 AM window. `fn_spin_expire_unfilled` and the trigger read back as written. No pool was waiting, and no Spin has ended since, so the trigger has not yet run on a real one.
- **Updates:** 10:00 PM (d961ffceb5) and 4:00 AM (a2db6293de) both sealed.
- **Nightly 35K of January 1** finished at 12:52 AM. No table stopped and no operational message went to the owner after 7:05 PM.
- **Late hands, 10:05 PM to 4:20 AM:** tournaments 11 of 7,218, cash 35 of 6,759. Every cash delay over 5 s was a heads-up table: an opponent left and the next one sat down 30 to 55 s later. The ruler counts that wait as delay.
- **One player missed an add-on** (3 Chip Turbo, 11:08 PM). His request reached the database after the one minute break had closed. Not charged. Whether his phone's clock was behind or his request was slow is not known.

## Open

- No real player has yet used the private close. Five matches closed and refunded on January 1, all by test accounts.
- #15477 (what waits for a merge window) needs the release-custody lane.
- The Mac restarted at 11:10 AM on January 1 with no crash report, and the external work drive lost its last few minutes of writes. The December 31 10:39 PM restart was a Wi-Fi driver panic.
- An engine migration that merges and installs after the selection is read as another repository's, so the cutover does not refuse it. Reported to release-custody at 11:16 AM.
- Unknown: what slowed the December 15 thaw (184 s), and when one 32.5 s thaw call happened.
- 923 of 2,616 World Hub test files are named in no workflow.
