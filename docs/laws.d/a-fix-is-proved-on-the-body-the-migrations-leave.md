# tests/a-fix-is-proved-on-the-body-the-migrations-leave.law.test.ts

Database proofs that install only the migration that made a fix stay green after a later migration takes the fix out. The December 31 proofs (Diamond burn supply, tournament statistics, private Spin waits, slow-hand alert, its unread warning, refused private close) run in a required check on the function as every migration together leaves it (`installNewest`, `tests/helpers/newestFunctionText.ts`), and each must refuse the body the fix replaced.
