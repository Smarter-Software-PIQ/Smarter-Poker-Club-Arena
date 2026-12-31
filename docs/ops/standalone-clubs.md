# Standalone Clubs: What Broke, Why, And What Stops It

Owner order, December 30, 2026: a standalone club always works, and nothing in it ever needs approval. Read this before changing a door that creates, starts, refunds or closes a club's games.

The common cause: most of these paths were built and watched through the Midway Union, where the field always fills and the engine makes the boards. A standalone club has two or three real players and games its owner made by hand, so it reached doors nobody else used.

| What the club saw                                                                                    | Why it broke                                                                                               | What stops it now                                                                                       |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| An owner's Heads Up or Spin could never be entered                                                   | The owner's door wrote the event and no table. The engine's own boards are written with theirs, and hid it | `anOwnerMadeHeadsUpHasATable.pg.test.ts`; the daily standalone run                                      |
| A player could not leave a tournament table that had not started                                     | The leave door needed a running engine, although a tournament leave only marks the seat                    | `leaveOccupancy` tests, with no engine and with one still starting                                      |
| A short event waited for hours                                                                       | Nothing refunded a field that never filled                                                                 | The 30-minute refund (#15236); the short-event notice says when                                         |
| The owner was alerted about a short event that was behaving correctly                                | The alert measured from the advertised start and did not know the refund rule                              | `aShortEventIsLateOnlyOnceItsRefundIs.pg.test.ts`                                                       |
| An event that started hours late opened with late registration already over                          | Late registration was counted from a start nobody played, and every retry kept the first one               | `lateLaunchStart` tests; `aLaunchResumedLate.pg.test.ts`                                                |
| A daily event was missing from the board                                                             | Two schedules with one name and time collided, and the refusal was logged as "already live"                | New events (#15280) and moved events are numbered: `aMovedEventIsNumbered.pg.test.ts`                   |
| An owner was never told why an event was missing                                                     | The reason was only ever written to the engine log                                                         | `ScheduleRefusalNotice` and its access tests                                                            |
| Club Financials did not open                                                                         | It required a Diamond vault row, and most clubs have none                                                  | The empty-row test from #15279; the daily run opens the page                                            |
| Billing could have refused a club's new games                                                        | One setting could switch admission from record to refuse                                                   | `billingNeverStopsAClubAddingGames.pg.test.ts`; `a-club-never-needs-approval-to-add-a-game.law.test.ts` |
| An owner could start a daily tournament and never stop it                                            | The only On and Off control was on the Union page                                                          | `clubRecurringSchedules.test.tsx`                                                                       |
| An owner was offered 5/10 and up, then refused; and could not run a 0.50/1 Lightning game beside 1/2 | Two stake rules named Midway's id and gave every other club less                                           | `aStandaloneClubRunsMidwaysCashStakes.pg.test.ts`                                                       |

## Rules That Follow

1. A game entered by taking a seat is created with its table, in one transaction, by every door.
2. A door that only changes the database does not require a live engine.
3. A clock a player pays for (late registration, rebuys) runs from the start that was played.
4. A refusal reaches the person who can act on it, in their club, in plain words.
5. No setting, plan or approval stands between an owner and a new game.
6. The refund rule in `emptyPastStartEvent.ts`, the notice in `fn_ca_short_event_notice` and the alert in `fn_ca_tournament_demand_start` say the same thing. Change them together.
7. A standalone club can do whatever a Midway game host can (owner, December 31, 2026). A rule about what a club may run never names a club or asks whether it has a union.
