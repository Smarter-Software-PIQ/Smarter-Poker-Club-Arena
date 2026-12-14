---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/HorseOptionSwitch.test.ts,
    server/src/engine/HorseStyleSwitch.test.ts,
    server/src/engine/horseDecision/styleSwitchDelivery.test.ts,
    server/src/engine/horseDecision/everyUpgradeHasALiveSwitch.law.test.ts,
    server/src/engine/horseDecision/styleSwitchRuntime.law.test.ts,
    tests/unit/horseOptionSwitchCli.test.ts,
  ]
---

### A database outage dropped every switched option to its default (PLO-OWNER lead-20, 2026-12-13)

- Symptom: on 2026-12-13 about 4:31 to 4:33:33 AM Chicago (release `c285943018da`) the engine could not reach the database for about 2.5 minutes. All 8 decision workers fired `option_switch_config_unreadable_seen` twice (16 fires) and each dropped 105 switched options to the release default, then restored them when the database answered: 49 rows that were ON went off (the PLO over-fold fix among them), 41 rows fell to a code-decided default, 19 off rows did not change, 3 shadow rows stopped recording. Three Horse-only cash hands (2 NLH, 1 PLO6) overlapped the window; 0 people were seated. Measured by worker live20 (`plo-lead16-01BNteGa/live20/LOG.md` item 4).
- Why and how: the failure rule was written on 2026-11-13 for the seven style options, which were new and all off ("a style option that cannot be confirmed stays off"), with a strict 120 second staleness bound. On 2026-11-14 the same holder was widened to every registered option and the rule was kept, changed only from "off" to "release default". Since then the operator's verified states live in the switch rows, not in the release defaults: by 2026-12-13 there were 105 rows. So "fail to the default" no longer meant "fail to the safe state"; it meant "play a configuration nobody verified, for the length of the outage". `styleSwitchDelivery.ts` posted `unreadable` after two failed 30 second reads and `OptionSwitchHolder.refresh` applied `OPTION_SWITCH_NOTHING_SWITCHED`. The alarm fired once per check but nothing kept the states.
- Fix: `LastGoodSwitchRead` (`HorseStyleSwitch.ts`), used by both holders. An unreadable or stale configuration keeps the last configuration the database answered, raises its alarm and `<family>_config_held_last_good_seen` (with an age receipt) at every check, and returns to the default only after `SWITCH_HOLD_LAST_GOOD_MS` (30 minutes) with `<family>_config_hold_expired_seen`. An invalid configuration stays strict. The `unreadable` message carries the main thread's last good read and its read time, so an idle or replaced worker holds the same configuration to the same deadline. The main thread's mirrors of the switch (receipt validation, the Omaha math core doors, run it twice) read the same held configuration. The status tool prints a `configuration hold:` line and `verify-pickup` names a hold.
- Guard: `HorseOptionSwitch.test.ts` ("HOLD THE LAST GOOD READ": the outage replayed through the real delivery, inbox and both holders; alarms at every check; recovery; bound expiry; never read; invalid strict; replaced worker), `HorseStyleSwitch.test.ts`, `styleSwitchDelivery.test.ts`, the amended condition 6 of `everyUpgradeHasALiveSwitch.law.test.ts` and law 1 of `styleSwitchRuntime.law.test.ts` (real worker decisions), `AFixedLimitProbeSwitchIsLive.law.test.ts`, `horseOptionSwitchCli.test.ts`. Operator notes: `docs/ops/horse-option-switch-outage-hold.md`.
- Gap (open): the hold is in memory only. An engine process that restarts during an outage has no good read and runs at the release defaults until the database answers.
- Gap (open): the split-trial holder (`HorseOptionTrial.ts`) is unchanged on purpose: any failure still means no trial.
- Gap (open): the status tool reads only `option_switch_config_*` receipts; the style holder's `style_switch_config_*` hold receipts are counted in telemetry but not printed.
