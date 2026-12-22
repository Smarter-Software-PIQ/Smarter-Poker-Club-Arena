# One Refused Hand Never Stops A Tournament (2026-12-22)

## What Players Saw

From the 04:00 CST engine release (ddb6a695) whole tournaments stopped dealing for one and a half to three minutes at a time: six times in the Morning Free Buy `a977ebe2`, three in the Midday `1b2e02f0`, plus three satellites and a smaller event. In the three days before it there is no such stop outside breaks.

## Why

Two faults, and it took both.

1. **The table dealt from a seat list older than a move.** #13961 began reading the next roster 650 ms before a long showdown hold ends and trusted it for 1.5 s. A balance move could park the table, take a player and release it inside that time. The dealt player had gone, and `fn_f06_retain_hand_continuation` refused the hand: `HAND_CONTINUATION_ROSTER_CHANGED`, SQLSTATE 55000. PostgreSQL logged 13 on 2026-12-22 and none in the 24 hours before the release. In all 13 a player left that table 0.5 to 1.1 s earlier and the previous hand was a long showdown, the only kind the early read runs on.
2. **One refused hand stopped the event.** The engine treated the refusal as an unknown outcome: fence the table and hand the event to a successor generation, which waits for every table to finish its hand. A refusal is not unknown. The statement rolled back and no card was dealt.

#14015, the same day, made the early read notice an ARRIVAL. It did not cover a departure.

## The Change

1. Reaching the pause gate throws the early read away. A seat can leave a live table only while it stands at that gate.
2. A prepared hand refused with 55000 on its first save is released through `fn_f06_cancel_retained_prepared_hand`, the door every abandoned prepared hand already uses, which refuses on any sign the hand started. The loop then reads the seats again and deals. A third refusal in a row, a release that cannot be proved, and every other refusal keep the fence. No migration.

## What Stops It Coming Back

`aSeatListIsNeverOlderThanAMove.law.test.ts` replays the move inside the early read's age limit. `ThePermitIsReservedUnderTheRest.test.ts` replays the refusal through the real deal and pins the three cases that must still fence. Both new behaviours fail on the code before this change. `prepared_hand_refused_and_redealt` in `engine_recovery_events` records each redeal; it is expected to stay at zero.

#13986 (open) widens the early read to holds of 2 s. It is safe only on top of this change.
