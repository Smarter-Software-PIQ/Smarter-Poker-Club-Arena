# A trigger function is judged at every trigger it serves (2027-01-01)

**What was wrong.** The PL/pgSQL body check judged a trigger function at the first of its triggers only. A body that fails when its DELETE trigger fires passed when its INSERT trigger was made first. A right body could be refused for a column that only its other table has.

**Why it broke.** Ten functions of production serve triggers whose transition tables have different names, and 51 that serve several tables read a column only some of them have. Each asks `TG_OP` or `TG_TABLE_NAME` first, which the checker cannot follow.

**The fix.** `scripts/ci/plpgsql-check-judge.sql` judges the body at each different pair of table and transition tables. A body that asks nothing must be right at all of them. One that asks for the operation is refused for a statement that fails at every trigger of a table, one that asks for the table for a statement that fails for every table. What fails only at some is printed as a note.

**Not refused by mistake.** Read from production's catalog: no existing function that does not ask for its table reads a column one of its tables lacks.

**What keeps it fixed.** `plpgsql-check-catches-a-body-that-cannot-run.yml` judges five bodies on one function with INSERT, UPDATE and DELETE triggers and one on two tables.
