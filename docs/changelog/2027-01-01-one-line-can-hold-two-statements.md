# One line can hold two statements (2027-01-01)

**What was wrong.** The PL/pgSQL body check refused two live bodies that are right: `fn_ca_promo_custody_is_conserved` and `smarter_private.hg_event_alert`. A migration that touched either would have been stopped.

**Why it broke.** Each writes its question and both answers on one line: `IF TG_TABLE_NAME = ... THEN x := NEW.id; ELSE x := NEW.grant_id; END IF;`. The checker names a line, not a statement. The first branch fails for one table and the second for the other, and the judge added them up to one statement that fails for every table.

**The fix.** On a line with several statements, failures are told apart by the SQL the checker reports or, where it reports none, by its message. A line with one statement is still judged as one, whatever its messages say, so a statement that is wrong for every table for different reasons is still refused.

**What keeps it fixed.** The check's self-test judges both live bodies word for word, a one-line question with a wrong column in one branch, and one statement that reads two tables' columns.
