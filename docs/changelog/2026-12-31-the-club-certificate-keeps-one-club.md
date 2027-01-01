# The club certificate keeps one club and its accounts

The standalone club certificate runs after every engine update, about seven
times a day. Every run opened a new private club with four new accounts and
retired them. A retired club keeps its owner and its players of record for good,
so each run left one club and four accounts behind.

It now plays every run in one standing private club with the same four accounts
(`scripts/ci/standing-certification-club.mjs`).

- The club is emptied before a run and after it, through the owner's and the
  players' own doors: recurring tournaments off, events ended, seats left, cash
  outs answered, chips returned to the bank, every game closed. A run that died
  half way is therefore put right by the next one.
- The run then proves the club is empty and that every chip since it began is
  still in the club or was retired as rake and entry fees. This replaces the
  proof the retirement door used to give.
- Migration `20261231231956` leaves the standing accounts out of the residue
  sweep, which would have retired the club between two runs, and measures the
  162 minutes a certification club may create scheduled events from the schedule
  instead of from the club.

Every rule that keeps reserved accounts out of real clubs, figures and messages
is unchanged. Opening and retiring a club stay covered by the Club Create and
Rabbit Hunt certificates.
