# tests/a-scratch-database-never-compiles-a-query.law.test.ts

The PostgreSQL servers started through `tests/helpers/scratchPostgres.ts` run with `jit=off`, as production does, so a statement's time limit is never spent loading and running the query compiler.
