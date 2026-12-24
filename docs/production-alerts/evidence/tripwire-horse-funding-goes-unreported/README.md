# Evidence: horse funding went unreported by the money tripwire

Read from production on 2026-12-23, 23:06 to 23:20 UTC. Rows 463228 to 463231, 463300 to 463302.

| UTC      | what                                                                      |
| -------- | ------------------------------------------------------------------------- |
| 17:43:00 | 329 horses at The Felt Society funded from its club bank, 1,226,616.12    |
| 17:44:21 | 1,000,000 sent from a union bank to a club bank                           |
| 17:44:36 | 331 horses at Deep Stack Society funded from its club bank, 1,128,543.58  |
| 17:46:00 | tripwire run 3362 opens the emergency freeze (2,355,189.82 in 60 minutes) |
| 18:29:20 | freeze cleared after 43 minutes, recorded as authorized by the owner      |

- Every one of the 660 ledger legs, and the union send, carries `actor_service = mgmt-api` and `db_role = postgres`:
  they were run through the database management API, not by the engine. All 660 recipients are horses.
- `chip_ledger` holds no other `horse_funding` in the previous 45 days, so this was not a routine top-up.
- No tournament started before 18:30 is still running, paused or on break.
- `20261223203638` is installed. It leaves `horse_funding` out of `platform_outflow` completely, alert tier included.

## Proof (PostgreSQL 16 here, 17 in CI; `SEED=0 tests/sql/money-tripwire-2026-12-11/run.sh`)

`before` for the FUNDING cases is production's current function (20261223203638).

```
 FUNDING a real drain beside a larger top-up freezes, and the freeze names the drain              | FAIL   | pass  |
 FUNDING a top-up under the alert tier stays silent                                               | pass   | pass  |
 FUNDING the 2026-12-23 batch (2.35 million) raises an alert and does not freeze                  | FAIL   | pass  |
 FUNDING the alert names the category and its amount                                              | FAIL   | pass  |
 FUNDING the same label from another house account still freezes                                  | FAIL   | pass  |
cases: 32; failing after the migration: 0; failing before it: 30 of 32
```
