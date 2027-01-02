# The Certificate's Horse Case Plays Two Horses, The Limit And A Full Table

2027-01-02. Owner order: a harder live case for borrowed Horses.

It used to play one Horse beside one player. It now opens a four-handed table and, in order:

1. turns Horses on with a limit that covers one, and one Horse joins a player who is alone;
2. waits for the next one to be refused, and for the owner to be told it is his limit;
3. raises the limit, and two play at once with the club bank's own chips;
4. seats another player in the last chair, and one Horse gives its own up while both players keep theirs;
5. turns Horses off, and every chip is back in the bank or retired as rake.

**Four chairs** because a chair is always kept open at a table of three or more, so two Horses and a player fill all but one. Hold'em is offered with six and nine chairs only, so the game is short deck, which Horses play.

**Running time.** The second Horse comes two to four minutes after the first, so the part takes about nine minutes instead of four.

**A Horse that goes broke is not played live.** Nobody can make that happen in a few hands. It is run on PostgreSQL instead: a rebuy inside the limit and one past it (`anOwnerBorrowsHorses.pg.test.ts`), and the engine's own rebuy and leave (`aBorrowedHorseSurvivesAnEngineUpdate.pg.test.ts`).

It still creates nothing it cannot put away, and still runs alone with `CERT_ONLY=horses`.
