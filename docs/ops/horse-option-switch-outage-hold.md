# Horse Option Switch: What Happens When The Switch Table Cannot Be Read

Written 2026-12-13 (PLO-OWNER lead-20, worker cfgfail20). Source of truth: `server/src/engine/HorseStyleSwitch.ts`
(`SWITCH_HOLD_LAST_GOOD_MS`, `LastGoodSwitchRead`) and `server/src/engine/horseDecision/styleSwitchDelivery.ts`.

## The rule

The engine's main thread reads the switch table every 30 seconds and hands the answer to every decision worker.
Each worker checks what it was handed at most once a minute.

| What the worker sees                                                        | What every Horse option does                                                                      | Receipts, at every check (`horse_brain_telemetry`)                                                                                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A fresh, valid answer                                                       | The switched value (on, off, shadow, on_shadow; style: off, shadow, canary, on)                   | `option_switch_<option>_<value>_seen` once per change                                                                                                     |
| The read failed twice in a row (`unreadable`), after at least one good read | KEEPS the last good read: on stays on, off stays off, shadow stays shadow                         | `option_switch_config_unreadable_seen`, `option_switch_config_held_last_good_seen`, `option_switch_config_held_last_good_<le5min\|le15min\|le30min>_seen` |
| Deliveries stopped and the last answer is over 120 seconds old (stale)      | KEEPS the last good read                                                                          | `option_switch_config_stale_seen` and the same two hold receipts                                                                                          |
| Either of the two above for more than 30 minutes since the last good read   | Release default for every non-style option; off for the seven style options                       | the cause (`_unreadable_seen` or `_stale_seen`) and `option_switch_config_hold_expired_seen`; `option_switch_<option>_default_seen` once                  |
| The answer arrived but is malformed (invalid)                               | Release default AT ONCE (style: off). Nothing is held, and a failure after it has nothing to hold | `option_switch_config_invalid_seen`                                                                                                                       |
| Nothing was ever read since the engine process started                      | Release default (style: off)                                                                      | `option_switch_config_unreadable_seen` once the read has failed twice; no hold receipt                                                                    |

The seven style options follow the same table under `style_switch_config_*`. The split-trial reading
(`HorseOptionTrial.ts`) is NOT held: any failure there still means no trial.

## Why 30 minutes

A worker that is holding cannot see a new switch write, so a hold must end. One release serves 3 hours; 30 minutes is
one sixth of a release, 15 times the 120 second stale bound, and 12 times the outage that prompted the rule.

## What it looks like to the operator

`node scripts/ops/horse-option-switch.mjs status` prints a `configuration hold:` line:

- `none`: no worker reported a hold in the window.
- `HOLDING LAST GOOD NOW`: a hold receipt was reported in the last 5 minutes. Workers are playing the configuration
  they last read. A switch write made now does NOT reach them until the table reads again.
- `held the last good configuration earlier`: an outage happened and ended; no option changed during it.
- `HOLD EXPIRED, DEFAULTS IN FORCE NOW`: the outage outlasted 30 minutes; every option is at its release default.
- `UNKNOWN`: a hold receipt has no readable time. Never read this as `none`.

`preflight` refuses a non-rollback write while any `option_switch_config_*` receipt fired in the last 15 minutes
(`ACTIVE_CONFIG_ALARMS`); the hold receipts carry that prefix on purpose. `verify-pickup` fails with
`PICKUP_CONFIG_HELD_LAST_GOOD` or `PICKUP_CONFIG_HOLD_EXPIRED` when a hold happened since its baseline.

## During a hold

1. Do nothing to the switch. The states in play are the ones last verified.
2. Find out why the engine cannot reach the database (`[HorseStyleSwitch] the style switch could not be read` in the
   engine log names the error and how old the held read is).
3. If an option must go off before the database is back: a write cannot reach a holding worker. An engine restart
   during an outage starts with no good read, so every option runs at its release default until the database answers.
   That is the same state the old rule produced on every outage; choose it deliberately, not by accident.

## Restarts

- A single replaced decision worker is handed the lane's last message. An `unreadable` message carries the main
  thread's last good read with its true read time, so the new worker holds the same configuration to the same deadline.
- A restarted engine process has nothing in memory. During an outage it runs at the release defaults until its first
  good read. The hold is not persisted to disk.

## The record

2026-12-13, about 4:31 to 4:33:33 AM Chicago, release `c285943018da`: the engine could not reach the database for
about 2.5 minutes. All 8 workers dropped all 105 switched options to their release default: 49 rows that were ON went
off (the PLO over-fold fix among them), 41 rows fell to a code-decided default, 19 off rows did not change and 3
shadow rows stopped recording. Three Horse-only cash hands overlapped the window; no person was seated. Root cause
section: `docs/horse-root-causes.d/a-database-outage-dropped-every-switched-option-to-its-default.md`.
