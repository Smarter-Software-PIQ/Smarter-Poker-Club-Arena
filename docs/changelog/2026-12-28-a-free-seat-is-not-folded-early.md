# A seat nobody can charge is not folded early (2026-12-28)

**What happened.** Lightning hand 63516392 (December 26, 8:38 PM Chicago). The big blind was all in for 0.31 of 1. The
small blind had 0.50 in and folded before its turn. The fold was recorded in the database and the player was released.
Then everybody else folded. The small blind already covered the all-in, so the hand controller had nothing to ask it,
dealt the board, and reported a showdown the small blind won. The database had it folded and refused the settlement
(`fold_type_disagrees_with_the_recorded_fold`), and the hand was voided.

**Cause.** The host called a seat priced when the bet level was above its chips. A short all-in blind leaves the level at
the full blind, which nobody is owed. Since December 22 the controller runs such a hand out without asking.

**Now.** An early fold is recorded only when a live opponent has put in more than the seat (`owesALiveOpponent`). The
opponent who has put in most can never be folded out, so the seat is certain to be asked. Until then the fold is held, as
a fold on a free check always was, and the first call or raise releases the player. If nobody calls, the board is run and
the player cannot lose more than the blind they had posted.

**Proof.** `aFreeSeatIsNotFoldedEarly.law.test.ts`, including 60 random hands with short blinds: every fold the database
is told of is the fold the settlement reports, for the same chips. It fails on the old host.
