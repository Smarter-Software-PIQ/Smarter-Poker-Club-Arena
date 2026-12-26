# A Refused Hand Ends Quickly And Says So

Follow-up to `2026-12-25-a-cashed-out-stay-is-never-dealt-again.md` (#14378) and `2026-12-25-a-moved-stay-is-never-dealt-again.md` (#14423). An audit of those two asked what else can go wrong before, during and after a hand the database refuses.

The database refuses a whole cash hand when a dealt chair no longer holds the stay it was dealt to. That happened three times: twice on December 15 and once on December 25 UTC. Every player in those hands was a Horse, and every stack came back.

## What was wrong

| Found                                                                                                           | Seen in production                                            |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The table was asked once when the dead hand could be closed. One miss cost ten more minutes                     | Table 3517278a waited 11 minutes, before that one ask existed |
| A player could not leave while the table was held: every request was answered 503                               | No, but the code allows no other answer                       |
| A voided hand and a slow hand got the same message, so the pot was shown pushed and then taken back unexplained | Yes, to an all-Horse table                                    |
| The note that a cash-out or move had no answer died with the engine, so its replacement could deal the seat     | Not seen                                                      |
| "Not now, the platform is frozen" counted as proof that an earlier, unanswered move request was over            | Not seen                                                      |
| A move that landed after both replies were lost was never announced to the player                               | Not seen                                                      |
| One refusal raised two critical alerts, and one said "later steps continued" when none had                      | Yes, all three hands                                          |

## What changed

- **Held table:** the same answer is asked again every 15 seconds for five minutes after the dead hand is due to close. Other causes keep the ten-minute clock.
- **Leaving:** the leave is recorded on the exact seat and finished by the next engine. Nothing that decides the dead hand reads what it writes.
- **Message:** "This Hand Was Voided. Every Player Keeps The Chips They Started It With." It is shown only for a cash hand whose dealt seat had ended. A lapsed lease or a deadlock keeps the old message, because the next engine usually settles those hands.
- **Unanswered requests:** the note now belongs to the process (`endedOccupancies.ts`), with the same 35-second limit. Only an answer that decides the move ends it.
- **Lost move receipt:** before the next deal the table asks for the stored receipt and sends the player to their new table. A failure there never holds the deal.
- **Alerts:** `postHandTasks.hand_history_failed` is the one critical. It opens the incident, both resolvers close it, and it now says what happened. The `ServerTableEngine.authoritative_hand_*` row is still written, as a warning, because the refusal rate and the abort door read it by source.

Horses and people take the same path in every case.

## Why it broke

Each earlier fix closed the door the last incident came through. None of them asked what happens when the answer never arrives, or what the table does after the refusal.

## Review, before release

- A player leaving a held table is asked about owed hands first, as at any other table. The first version told a winner they had left while their stack was still posting blinds.
- The stored receipt of a move is asked for beside the deal. The deal waits two seconds at most, other seats never wait for it, and one player's lost reply cannot fail another player's move.
- A swap partner told late has their seat checked first, so no view jumps.
