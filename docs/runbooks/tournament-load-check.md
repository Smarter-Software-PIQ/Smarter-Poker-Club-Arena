# Tournament Load Check

`.github/workflows/tournament-load-check.yml` plays a full-size tournament on each release candidate and on the engine it would replace, and writes the answer on the candidate commit as the status `tournament-load/compared`. It starts when the candidate's image is prequalified, and when a Backup finishes. Whatever started it, it first plays the certified build the next cutoff would take, if that has no answer against the live engine.

| Status    | Meaning                                                         | What to do                                                   |
| --------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| `success` | Deals and serves the add-on break as fast as the serving engine | Nothing                                                      |
| `failure` | Slower, twice in a row. The description says in what            | Read the run's summary, find the change, fix or revert it    |
| `error`   | The check could not tell                                        | Read the run, which is red. It says nothing about the engine |

## What It Plays

One nine-handed turbo, 25 to enter, 621 Horses on 69 tables, through entry, every hand, late entry, table balancing and the 60 second add-on break after level 1. Entry, seating, hands and add-ons go through production's own functions on production's schema (the copy the Backup certified on, Horses only). The engine is the exact release image. `link.mjs` holds every database call for 75 ms, because beside its database an engine that waits for a call looks as fast as one that does not.

## What It Compares

The delay is production's own ruler, `fn_ca_hand_gap_unintended_delay`. Limits are in `judge.mjs`: typical delay +30 ms, p95 +100 ms, late hands +5 points, add-on break 1.5 times plus 10 s, Horses missed +2% of the field, hands dealt under 60% of the serving engine's. Every limit is against the serving engine on the same machine, minutes apart.

## The Practice Stall

After the event is measured, `link.mjs` loses every third database answer for twelve seconds, the shape of the December 25 stall at 9:49:50 PM Central. Two minutes later `stall.sql` counts the tables that can deal and have not finished a hand in 100 seconds. A candidate with more than one frozen table over the serving engine's count is `failure`. If either engine's stall was not read, the summary says `not read: the practice stall` and nothing is refused for it.

## Twice The Field

`players=1242` plays 138 tables, about double an evening's load. It never writes a status: it answers how much room there is, not whether to ship.

## Whether It Refuses A Release

`scripts/ci/tournament-load-policy.json` decides, read from protected main at each cutoff by `scripts/ci/select-daily-engine.py`:

- `"slower": "report"`: the selection records the answer (`tournamentLoad` in `daily-selection.json`) and ships as before.
- `"slower": "refuse"` (the setting since December 25, 2026): a candidate measured slower than this serving engine is passed over with the reason `deals tournaments slower than the serving engine`, and the next older certified build is tried.

No answer, `error`, an answer against another serving engine and an unreadable status or policy never refuse a build. The policy file is not a release control, so changing it stales no certificate.

## Running It By Hand

```bash
gh workflow run tournament-load-check.yml -f candidate=<sha> -f serving=<sha>
gh workflow run tournament-load-check.yml -f candidate=<sha> -f players=1242
```

Leave `serving` out to use the live engine. Nothing is written on the commit unless `publish=true`.

## When It Cannot Tell

The run is red and `check-main-is-green.mjs` raises it when it stays so. The release goes on without an answer.

- `the schema did not restore`, `the event could not be made`: production's schema moved past `fixture.sql`. Fix the fixture.
- `only N of 621 Horses entered`: the entry door refused; the first refusal is in the message.
- `it was never live`: the engine image did not boot. The Backup's own certification judges that.

## Why The Backup Soak Cannot Answer This

Its copy cannot deal a tournament hand. The seed leaves out the `accounting_` tables, so every tournament entry on it is refused with `tournament_fee_not_captured_by_original_producer` (205 times in one certification on December 25, and no tournament hand in its history). Its Data API also has no `pgrst.db_pre_request`, so a tournament manager would be refused next with `F06_PROTOCOL2_REQUIRED`. Every certificate read that day graded cash hands only. `fixture.sql` puts back what the event needs.
