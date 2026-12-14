# Horse Option Tools: Engine-Emit Preflight, Per-Option Breaker, Pickup Bar From The Engine, Style Hold In Status (2026-12-13)

Tooling only: no Horse decision, option, switch row or migration changes.

## What Changed

- `scripts/ops/horse-option-preflight-lib.mjs` / `.mjs`: a new check, "the engine image carries every file the
  change's runtime code imports". Every changed runtime `server/src` source must import only JSON tables listed in
  `server/tsconfig.emit.json` `files` and modules `server/tsconfig.runtime.json` does not exclude. The preflight also
  runs `aRuntimeSourceImportsOnlyEmittedJson.law.test.ts`. Why: #13368 added a river table its option code imports,
  passed the preflight, and went red only in hosted "Compile the engine" (the built engine would not have carried
  the table). Replayed on #13368's first head `bbf8e75f9fe`, the check FAILs and names the table.
- `scripts/ops/horse-option-shadow-watch-lib.mjs`: the breaker part of the DIRTY verdict reads the option's own stage
  trip counter (`option_shadow_<option>_stage_self_disabled_seen`), not the shared one that adds up every option's
  trips. On Dec 13 the 10 trips since Dec 10 were all from two blind-defence options, yet every option in shadow read
  DIRTY. The shared count stays in the report. The inline breaker has only a shared counter: it is DIRTY when no
  other option re-decided in the window, and otherwise reported as not attributable.
- `scripts/ops/horse-option-switch-lib.mjs` / `horse-option-switch.mjs`: `verify-pickup` takes its worker bar from
  the engine's own `/health` (`liveHorseDecision.workerCount`) unless `--min-workers` is given. The fixed bar of 8
  failed every pickup since the engine host went to 4 decision workers (Dec 13 4:48 AM, #13304/#13345). With no
  count from the engine it falls back to a floor of 4 and says so; the bar is never 0.
- `horse-option-switch.mjs status`: a new line, `style holder configuration:`, with the style holder's own
  `style_switch_config_*` alarms and hold receipts (holding now, held earlier, hold expired and the style options off,
  or unknown). `--json` carries `styleConfig`. Independent of #13362, which adds the hold: before it lands the line
  shows the alarms only.

## Tests

`tests/unit/horseOptionPreflight.test.ts`, `tests/unit/horseOptionShadowWatch.test.ts`,
`tests/unit/horseOptionSwitchCli.test.ts`: each new test fails on the old code.
