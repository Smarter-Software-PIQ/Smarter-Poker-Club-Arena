# A Cashed-Out Stay Is Never Dealt Again

Incident key `dealt-after-cashout`, alert rows 463803 to 463807, 463809 and 463810.

## What happened

Table 3517278a (PLO6 0.10/0.25, six horses), hand 63349800, December 25, engine cef80f697. All times UTC.

| Time        | Event                                                                                   |
| ----------- | --------------------------------------------------------------------------------------- |
| 01:36:08.54 | The next hand's roster is read, 400 ms before the previous hand's display ends          |
| 01:36:08.95 | A horse that had banked its win is cashed out: 242.98, credited once                    |
| 01:36:10.44 | The next hand starts with that horse dealt in. No roster read happened in between       |
| 01:36:56.81 | The database refuses the hand whole: exact seat generation missing or replaced          |
| 01:37:02.25 | The rebuilt engine asks about the hand, is refused, and holds the table for ten minutes |
| 01:47:07.40 | Asked again, the database disposes the hand                                             |
| 01:48:16.85 | The table saves a hand again                                                            |

No chips moved in the refused hand and the cash-out was correct. The table saved nothing for about 12 minutes.

## Why

1. #14226 (merged December 24, 10:27) began reading the next cash roster before the previous hand's display ends. The bank-the-win exit runs after that read, at the hand boundary. The older answer was then adopted and put the paid horse back in its seat.
2. The database disposes such a hand itself once it is two minutes old. The engine first asked six seconds after the refusal and then waited ten minutes.

## What changed

- `atomicCashout` is the one door for a cash departure. It now records the stay named in each committed receipt.
- `adoptSeatRoster` and `revalidateDealRoster`, the last check before the deal, refuse a recorded stay. A player who sits down again has a new stay and is dealt.
- A table held on `HAND_SUBMISSION_HANDOFF_STATE_CHANGED` is asked again after 125 seconds, when the disposal is due. If the answer is the same, the ten-minute clock applies.

This adds no database read and no wait to the deal. Horses and people take the same path.
