# tests/chip-dump-reads-the-chips-that-went-in.law.test.ts

The chip-dump detector takes what each player put in from `hand_history.actions` (bet, raise and all_in are street totals, calls and posts are increments, dead money is extra, a return comes off), never from a `players[].chips_invested` key the engine does not write. It reads each cash hand once, nets both directions, names horses as data without leaving anybody out, always reports the hands it scanned, refuses a scan that finds no invested chips or cannot add hands up to their own pots, and writes only its own rollup.
