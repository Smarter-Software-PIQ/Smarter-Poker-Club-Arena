---
group: Opponent Records
options:
  [
    holdemCashOpponentAveragesComeFromPeople,
    holdemTournamentOpponentAveragesComeFromPeople,
    omahaOpponentAveragesComeFromPeople,
  ]
guards:
  [
    aStrangerIsGuessedToPlayLikePeople.law.test.ts,
    tests/the-averages-fit-counts-people-only.law.test.ts,
  ]
---

### A stranger was guessed to play like a Horse (pooled42, 2026-12-25)

Owner, 2026-11-26: "the stats need to be used against human players, not horses".

- Symptom: a decision reads eight averages about a player it does not know (how often he plays a hand, raises, raises first in, 3-bets, folds to a 3-bet, bets when checked to, folds to a bet, calls a river bet). They were measured on 1,000 Horses and no person. People play 0.40 of their hands at a full Hold'em cash table where the average says 0.21, 0.65 in PLO4 where it says 0.28, and fold to a 3-bet 0.26 where it says 0.56 (PLO4 0.04 against 0.35).
- Why and how: the table was built on 2026-10-16 to tell whether a player is unlike a Horse, and Horses were the right population for that. Later readers took its averages for a second job, the first guess about a stranger's rates, and nothing said the two jobs need different people. The table's record says whose play it is; no check compared that with what a reader does with it.
- Fix: three options, each default OFF, with one code path. For the length of a decision `exploitEnvelopeFor` returns the same cell with its eight means measured on people, by game, cash or tournament, and table size. Every reader of the envelope takes them. `holdemCashOpponentAveragesComeFromPeople` covers Hold'em cash after the flop, Lightning included (before the flop is the owner's: every preflop decision is the same bytes); `holdemTournamentOpponentAveragesComeFromPeople` covers Hold'em tournaments; `omahaOpponentAveragesComeFromPeople` covers PLO4 and PLO5.
- What stays: the envelope's edges, which stay measured on Horses (they are fixed lines past which a read acts, not averages, and people's own spread is so wide that almost nobody could be read as a maniac against it), and the presumed-aggressor rule, whose line the owner defined on the average Horse (`presumptionEnvelopeFor`). PLO6 and every other game have no people cells here and are unchanged.
- A consequence, on purpose: where people's average lies past an edge, a stranger is read as past it from his first hands (PLO5: loose; most games: does not fold to a 3-bet). That is what people do. It holds for a Horse stranger too, until his own record answers, because nothing may ask who a player is.
- Guard: the first law holds the cells to people only, the edges and the owner's line in place, each option to its own games, and names the only two files that may read the Horse numbers past the options. The second holds the fit: a Horse in no cell, a fold the clock made for nobody, nobody above a fifth, a thin cell to a broader people cell or no table at all.
- Gap (open): PLO5 people are 26 players, and one of them gave 86% of the answers at a full table. The cap leaves him a fifth of a cell; it does not make 26 people many.
- Not changed, on purpose: `corroborationCandidate` picks which players' other table size to load by the Horse averages, and its one caller (`createDecisionOpponentProfilePacketReader`) is called by nothing but tests. A live decision gets every opponent's other table size from the worker's own memory (`pooledPublicProfiles`), so there is no choice to bring under the options; the read of that other size does take people's averages. The guard fails if the reader gets a live caller.
- Gap (open): the averages of single spots (the pooled tables of what a player does at one node) are other tables with their own records and options. These options do not touch them.
