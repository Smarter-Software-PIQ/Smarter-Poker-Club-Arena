# Every Waiting Knockout Counts From Its Own Start (January 1, 2027)

## What Was Wrong

A real tournament was stopped from inside on a copy of production's schema (the freeze rehearsal, #15754): another transaction held one busted player's row for seven minutes. The database cancelled each attempt to record the knockout after eight seconds. The bust stage then ended its pass as progress and started the one wait clock of the whole field again, so the knockout always read a few seconds old:

- the stalled-bust watchdog never handed the event on, so its announced pause could never start;
- `poker_tournament_unrecorded_bust_seconds` was never published and `TournamentBustsNotRecorded` never fired;
- every pass that recorded nobody also gave the restart budget back.

Only the database's minute watch told the owner, after about five minutes.

## What Changed

- Each busted player has their own clock (`server/src/tournament/knockoutWaits.ts`), from the first pass that saw them until they are recorded, buy back in or leave the roster. Progress for one player never touches another's.
- An error or a timeout is not an answer, so it never starts a wait again. A refusal is an answer: a restart would ask the same door the same question, so the watchdog does not count a refused knockout (one refused bust does not freeze an event) and the alert does.
- The restart budget comes back when a knockout is really recorded and those that were waiting at the hand-off no longer are. Otherwise one stuck knockout in a busy field got a fresh budget with every other bust.

## Proof

The engine serving that day failed the rehearsal's two knockout cases. With this change the same cases pass: noticed in about 35 seconds, handed on after two minutes, one message, and past three restarts one announced pause that ended within seven and a half minutes, with order, prizes and chips exact.
