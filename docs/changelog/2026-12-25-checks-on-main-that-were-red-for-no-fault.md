# Checks on main that were red for no fault

**Seen.** On 2026-12-25 Cron Health, Scoped Cashier UI Proof and Deploy Monitoring failed on main. The live drift half of Production Integrity Audit is #14434's.

## Cron Health (red since December 16)

- **Why.** `20261216163000` changed `fn_ca_cron_failure_watch` by an anchored edit. The check read only full definitions, so it compared production with the body before the edit. Production was right.
- **Fix.** `currentFunctionBody` replays anchored edits. All three watched functions now equal production. An edit it cannot replay is "could not tell" (exit 2).
- **Stays fixed.** `tests/cron-health-compares-the-body-main-describes.law.test.ts` refuses a pull request whose edit of a watched function cannot be replayed.

## Scoped Cashier UI Proof

- **Why.** The proof judged the live client's publisher while that run was still finishing: one second before it succeeded (51732516296) and five seconds before (51727367651).
- **Fix.** It waits up to about six minutes for the publisher to finish. A failed or unfinished publisher is still refused. The lobby proof had the same race and the same fix.
- **Stays fixed.** `tests/a-live-publisher-is-read-when-it-has-finished.law.test.ts`.

## Deploy Monitoring

- **Why (04:10 UTC).** Several pull requests merged as a migration window opened. The run read main, then found a newer monitoring change and ended red, leaving it to the next run.
- **Fix.** A push run deploys the newer payload. A recovery event names one commit and still refuses.
- **Stays fixed.** `tests/a-newer-monitoring-payload-is-deployed-not-refused.law.test.ts` runs the workflow's own step in a real repository.
- **Not changed (04:48 UTC).** That run said a rule was ahead of the running engine. It was true until the engine released, and the 10:15 UTC run was green.
