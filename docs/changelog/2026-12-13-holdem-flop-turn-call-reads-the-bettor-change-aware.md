# Hold'em flop/turn facing bets read the bettor with his long-run record and a measured change detector (holdemFlopTurnCallReadsTheBettorChangeAware, default OFF)

2026-12-13, PLO / Horse strategy lane lead-20 worker holdemreads20 (lane folder plo-lead16-01BNteGa/holdemreads20).

Lane audit nlh7-cash (Dec 6-13): the Horses' stored frequency reads are accurate but short (every counter has a 30-hand
half-life, about 44 effective hands; a 1,782-hand player is read on his last ~44), they are split by table size (9% of
decisions against people used the prior while the person's own record existed at another size), and facing pot-size
turn and river bets the Horses fold 67-72% where a call breaks even at 47%. New option, default OFF: in NLH cash heads-up
flop/turn facing the street's first bet, the bettor's read joins his recent window and his long-run HUD record by a
measured change detector (no fixed half-life), a thin table size borrows his other sizes, and the fold/call is priced on
people's cell moved by his read, the Horse's region equity and the measured later-street cost; two-way, only where his
read supports the change. Off: identical (flag-off 0 differences). Registered by its migration (no switch row). Not
graded: bars hashed before any grade data; earliest grade 2027-01-11. Authority:
docs/horse-option-authority.d/holdemFlopTurnCallReadsTheBettorChangeAware.md.
