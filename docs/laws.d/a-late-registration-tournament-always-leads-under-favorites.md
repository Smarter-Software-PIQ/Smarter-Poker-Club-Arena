# tests/a-late-registration-tournament-always-leads-under-favorites.law.test.tsx

Dan 2026-12-26: tournaments in late registration (`status === 'late_reg'`, including production rows stored as `status = 'RUNNING'` with an open late-registration window) must always appear at the very top of the game lobby right under host pins and floating favorites until late registration closes, never at the bottom and never sliced off the ALL tab's ten-MTT cap. The moment late registration closes (`status` becomes `'running'`), `runningLast` drops them to the bottom under Running.
