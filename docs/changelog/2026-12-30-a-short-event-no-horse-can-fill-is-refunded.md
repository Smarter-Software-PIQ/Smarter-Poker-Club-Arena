# A short event no horse can fill is refunded

"Tournaments run, they do not cancel" (August 19) depends on a horse taking the
empty seat. QUICKSHOP POKER 2027 was a real event in POW poker, a standalone
club of two members and no horse. Both entered, it needed three, and nothing
could ever end it: the October 15 cancel covers only an event nobody entered. It
sat REGISTERING from 3:15 PM Chicago on December 30 with both buy-ins held,
until a third person joined the club at 4:05 PM.

The owner approved one exception. Thirty minutes past its start, an event still
short of its minimum whose entrant pool holds no horse, on complete reads of
both, is cancelled through `atomic_cancel_tournament`, which refunds every entry
in full, fee included. The roster is read again at the moment of the cancel: a
player who entered since, or a launch already seating people, stops it. A club
with a horse, an unreadable pool or an unreadable roster keeps the August rule.

`server/src/tournament/aShortEventNoHorseCanFillIsRefunded.test.ts` covers the
rule and the engine path. The launch failure that followed at 4:05 PM was a
different defect: see `2026-12-30-the-chip-supply-counts-the-early-bird-bonus.md`.
