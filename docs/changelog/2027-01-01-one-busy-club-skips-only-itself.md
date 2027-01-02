# One Busy Club Skips Only Itself When Horses Arrive

**Seen.** A test of #15728 failed once on a slow runner. The arrival of Horses met a club's setting row that its owner was changing, waited its 100 ms and gave up.

**Cause.** `fn_club_horses_arrive` looks at every club in one call. That wait stood outside the part that deals with one club's error, so it ended the whole call. A Horse just seated in another club was unseated again, and nobody came anywhere until the next cycle. No chip was lost: lending and seating are undone together.

**Now.** What is done for one club is kept or undone by itself. The busy club is named in the answer and asked again next cycle; every other club keeps its Horse.

**Kept that way by** the case "a club whose setting is being changed is skipped alone" in `tests/unit/anOwnerBorrowsHorses.pg.test.ts`. It fails on the body before this.
