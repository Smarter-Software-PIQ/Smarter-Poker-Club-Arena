# Reds On Main That Were Not Answers

2026-12-28. Checks only: nothing changes at a table or in the database.

- **Every published client has a complete verdict** read 486 runs one after another and was cancelled at its 10 minute
  limit in 6 of 13 audits. It reads eight at a time (about 90 seconds). The answer is unchanged.
- **The full-size ledger self-test** took the indexes away from a read no played path made any more (issue 14866), so it
  failed as if the check were blind. A cashout request, which a player waits for and which still makes that read, is now
  a played path, and the self-test says "could not tell" when its example has gone.
- **A repair of named rows** (#14910) refuses on a copy that does not hold them. That is named NOT INSTALLED now; any
  other failed install stays "could not tell". Builds on #14865.
- **The column shape was never captured.** The capture job did not check out `column-shape.sql`, so since December 26
  the copy's rows kept every nullable column NULL. It is checked out now, and a law reads the job's own file list.
- **Horse Phase 14** was red for 52 days because of one private V56 replay, asked for once on November 6 and refused.
  Nobody asked again: that replay is retired. The workflow runs only when a person asks it about one plan, so its
  refusal is an answer to him and not a red main.
- **Ledger days** December 24 to 27 are anchored (issue 14687).
