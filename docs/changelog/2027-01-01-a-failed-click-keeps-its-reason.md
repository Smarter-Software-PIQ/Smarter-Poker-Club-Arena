# A failed click on a live stack keeps its own reason (alert 371597)

**What happened.** The desktop table check failed after the 08:51Z publish on January 1 (Post-Deploy E2E run
53115539381, job 164479100221): "a click on a stack at a live tournament table switches chips and BB" ended with a
30 second timeout waiting for the save.

**Cause.** The table was on its hourly tournament break. Table `cf5be79f` dealt its last hand at 08:55:09Z and the next
at 09:00:39Z, and the break screen covers the stacks. The check already has a rule for this: a table that is not
dealing is skipped. It never got to apply it. The helper starts a 30 second wait for the save and then clicks. When the
click could not land, the abandoned wait failed as well, and that second failure ended the test while it was asking the
engine whether the table was still dealing ("Request context disposed").

**Fix.** The abandoned wait no longer ends the test. It is still awaited after a click that lands, so an account that
did not keep the choice still fails. No limit changed and nothing is retried.

**Kept from coming back.** `tests/unit/aStackClickThatFailsKeepsItsOwnReason.test.ts` runs the real helper against a
table that cannot be clicked. Both cases fail without the fix.
