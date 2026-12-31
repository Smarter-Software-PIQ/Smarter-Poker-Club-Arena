# A figure on screen is cut, never rounded

Written November 27 as #12313, which never merged. Rebuilt December 31. By then 38 more rounded figures had reached the screen in new code (seven new number formatters and 31 `toFixed` beside a unit, found by this change's own scan), so the scan is what keeps the rule.

Dan, 2026-11-27: "NUMERS AFTER A DECIMAL NEED TO STOP AFTER 2 DIGITS ANY WHERE AND EVERYWHERE." Dan, 2026-09-04: "ABSOLUTELY ZERO ROUNDING ANYWHERE EVER."

PR #12250 (`2026-11-27-figures-stop-at-two-decimals.md`) made the shared chip formatters and the bare `Number#toLocaleString()` default stop at two decimals by cutting digits. Figures could still reach the screen rounded in five other ways:

1. a screen's own `new Intl.NumberFormat(..., { maximumFractionDigits: 2 })`, which rounds (and with no limit, rounds at three);
2. `value.toFixed(1)` or `toFixed(2)` printed next to `%`, `x`, `BB`, `Min`, `Days`, `Chips`;
3. `Math.round(x * 10) / 10` interpolated into text;
4. an explicit `toLocaleString({ maximumFractionDigits: 2 })` or `{ maximumFractionDigits: 0 }`: the PR #12250 cap left any call asking for two or fewer places as written, so it still rounded 0.999 up to "1";
5. the money helpers in `src/lib/utils.ts` and several helpers inside `src/utils/format.ts` itself (`formatStackChips`, `formatTableChips`, `formatBigBlinds`, `pct`).

## The root

Three helpers in `src/utils/format.ts`:

- `cutFixed(value, places)`: the shape of `toFixed` (no grouping, exactly `places` decimals, at most two), digits cut. 0.999 -> "0.99", 1.005 -> "1.00", -0.004 -> "0.00".
- `cutTo(value, places)`: the number shown at `places`, cut, used where `Math.round(x * 10) / 10` was interpolated.
- `cutNumberFormat(locales, options)`: replaces `new Intl.NumberFormat`. Same separators, currency and minimum places, at most two decimals, `roundingMode: 'trunc'`, and the value is cut by its digits first so an engine without `roundingMode` cuts too. Never prints "-0".

Arithmetic noise is not a digit: 0.29 \* 100 is 28.999999999999996, and a bare cut would print a 29% stat as 28.9%. Each helper reads the value at fifteen significant digits first (the precision a double carries), which returns that noise to 29 and leaves every real figure, 0.999 included, untouched. The browser default in `src/utils/twoDecimalDisplay.ts` now does the same, and adds `roundingMode: 'trunc'` to every `toLocaleString` call that names no rounding mode, so the 58 explicit `{ maximumFractionDigits: 2 }` calls cut too. Percent, compact and significant-digit calls keep their own place counts.

Not changed, on purpose: values sent to the server (`p_amount: amount.toFixed(2)` and the other cashier, credit and wallet intents), CSV exports (`statsCsvExport`, `CreditAdminPanel`, `CashierTradePage`, `pokerStarsExport`), the plain-text cashier receipt in `CashierResilience`, SVG paths, CSS durations and pixel values, cache keys, logs and error reports, input field values (`UnionStatementsPage` pay amount, `MemberRakebackEditor`), `src/config/spinSpec.ts` (its developer invariant message is mirrored byte for byte into the engine), and `Math.round(x * 100) / 100` used to clean cents in arithmetic. Those are payloads, measurements and money math, not a figure a player reads.

## What a player now sees differently

Only figures whose next digit is 5 or more change, and each one by one unit in its last place, downward: a 0.3636 ITM reads "36.3%", a 1.0909 ROI reads "109.0%", 4.25 BB/100 reads "4.2", and the Donkey Cross street-five multiplier that read "5.57x" reads "5.56x".

## Tests

New law `tests/display-figures-are-cut-never-rounded.law.test.ts` (registered in `docs/laws.d/display-figures-are-cut-never-rounded.md`): unit checks for the helpers and the shared formatters, and a scan of `src/` that refuses a `new Intl.NumberFormat` outside `cutNumberFormat`, a `toFixed` printed beside a display unit, and an interpolated `Math.round(x * 10) / 10`.

Tests that pinned a rounded figure now pin the cut one.

`formatBigBlinds` keeps the December 25 rule that a live stack never reads "0 BB": chips too few to make a tenth read "<0.1 BB".

## Also here

- From #4971: on a hand run two or three times, the replay named the hand made on the first board only. Once the boards differ it now names each run, as the showdown already did.
