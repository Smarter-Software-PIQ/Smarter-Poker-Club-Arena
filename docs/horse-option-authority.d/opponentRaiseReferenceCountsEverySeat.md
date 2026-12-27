# opponentRaiseReferenceCountsEverySeat: Authority For The Live Switch

**State: OFF.** Ships dark: default OFF in source, read `=== true`. **Evidence NOT MET**: not graded. Bars written and hashed before the option code (lane folder `plo-lead16-01BNteGa/identity44/BARS-IDENTITY.md`, section 1, sha256 `d285a0036ec8707a75e3b92844cf0dec37fc87825765dec96798e1f8b32dcb5a`).

Built 2026-12-25 by worker identity44 of the PLO strategy lane (lead-26).

## Owner's Order

The standing rule (owner rule 8, CLAUDE.md 10.5; "one policy for every opponent", 2026-10-27): whether an opponent is a person or a Horse never selects a strategy.

## Why

The style read (`styleRaiseRespect`, ON) compares how often a player raises with a reference rate. `HorseMind.styleHorseReference` counts that rate only from Horse seats, and only in hands a person was dealt into. The same hands played by other seats give another reference, so who the players are moves how every opponent's raise is read. In the 72 hours of hands with a person before 2026-12-25 1:00 PM Central the rate was, for Horse seats against every seat: Hold'em cash river 0.057 against 0.069 at full tables and 0.084 against 0.103 short-handed; PLO5 cash turn 0.061 against 0.082. A higher reference makes more players read as rare raisers, so a one-pair hand folds to a raise a little more often.

Root cause: `docs/horse-root-causes.d/decisions-asked-who-is-a-person-outside-the-files-the-law-read.md`.

## What It Does

The reference counts every seat of every hand the worker learns: live, in the boot rebuild, and in the hands `opponentMemoryCountsEveryHand` loads when that option is on too. The origin of an action and `has_human` are not read. While on it stands in for today's reference, so no hand counts twice. The boot rebuild itself still reads only hands with a person (`opponentMemoryCountsEveryHand` is the fix of that). Same learner, same threshold of 200 chances, no database read, no random draw. The small map is kept with the option off and read only with it on.

## Receipts

Per hand: `opponent_every_seat_reference_changed` (the action differs from the same decision with the option off, same random position). Counter: `opponent_every_seat_reference_read` (a raise signal moved because of it).

## Evidence

Not graded. How rare it is: on Dec 22 to 24 raise respect fired in 11 of 2,501,698 decisions and changed 2 actions, value raise respect fired in 4. A grade by replay may end as too rare to grade.

## Prior Anchor

- Baseline: the live thresholds of the style read, untouched.
- Population: every seat of the hands learned, one rate for every opponent.
- No unshown card is read.

## Replay

- Replay: NOT RUN (not graded yet)

## Tests

`server/src/engine/noDecisionReadsWhoIsAPerson.law.test.ts`

## Off Status

- Off status: needs a test. Bars set 2026-12-25, grade days from 2026-12-27; the lane lead books it. It acts rarely (the live read changed 2 actions in three days).
