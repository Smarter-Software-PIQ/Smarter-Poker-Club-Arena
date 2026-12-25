# ON Horse options that have not acted (scripts/ops/horse-option-dormant.mjs)

Read-only. Weekly (Mondays) and after any switch change. It never changes a switch.

    node scripts/ops/horse-option-dormant.mjs [--days 14] [--until ISO] [--json] [--save-bundle f] [--from-json f]

## Why it exists

`omahaRiverBluffIsPricedOnRangeAdvantage` was ON from Nov 27 and changed no decision after Dec 3 4:22 PM CST, when
`omahaRiverBluffIsPricedOnPeopleFolds` went ON: both turn the same heads-up river check into the same bet and
people-folds acts first. For 18 days the switch count read "78 on" and nothing asked, option by option, whether an ON
option still acts. Root cause and guards: `docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md`.

## What it reads

- `ca_horse_style_switch` (state `on`) and `ca_horse_style_switch_audit` (when each went on).
- `horse_brain_telemetry`: the option's acted receipts (`scripts/ops/horse-option-acted-receipts.json` and its
  fragments: keys and prefixes), every hand, people or not. "Acted last" is the last UTC day one of them fired (120-day
  lookback); "in window" is their fires in the window. A receipt two options list counts for both; the row says when
  only shared receipts fired.
- `ca_horse_hand_receipts`: hands with a person that carried the option's per-hand receipt in the window (only the
  options that record per hand; the others say "not recorded per hand").
- `docs/horse-option-preemption.json`: the declared pre-emptions (which ON option acts first on the same decision).

## Verdicts and exit

| verdict         | meaning                                                                    | what to do                                                                                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACTIVE          | acted at least once a day on average in the window                         | nothing; "nothing since <day>" means it acted earlier in the window and has been quiet 4+ days: look at its game's traffic                                                                                                                                                                           |
| RARE            | acted in the window, less than once a day                                  | nothing unless its grade assumed more                                                                                                                                                                                                                                                                |
| PRE-EMPTED by X | no act in the window; ON option X is declared to act first on its decision | it changes nothing while X is on; switching X off wakes it (the switch preflight, check 11d, names it and refuses on a stale table without `--ack-wake`). Lead decides: keep it as X's fallback (refit its tables first) or switch it off for clarity                                                |
| NOT ACTED       | no act in the window, nothing declared explains it                         | replay it ON vs OFF with the live switch snapshot (`scripts/ops/horse-decision-crossbuild-replay.mjs`, set full) and a control with each suspected pre-empting option off; record a pre-emption you find in `docs/horse-option-preemption.json` (law: `aHorseOptionsOnOneDecisionDeclareTheirOrder`) |
| RECEIPT MISSING | the option declares no acted receipt: the report cannot see it act         | judge it by replay only                                                                                                                                                                                                                                                                              |
| UNREAD          | the telemetry read failed                                                  | rerun                                                                                                                                                                                                                                                                                                |

Exit (`scripts/ops/ops-report-exit-codes.mjs`): 0 every ON option with a receipt acted in the window; 10 one or more
PRE-EMPTED or NOT ACTED; 12 a read failed (named on stderr); 64 bad arguments; 70 no report.

## What it does not tell

Telemetry receipts include "kept" and "withheld" receipts that fire where the option was consulted and left the
decision as it was: ACTIVE means the option is reached, not that it changes decisions. Whether an option changes
decisions is the replay's answer (ON vs OFF on the live switch snapshot).
