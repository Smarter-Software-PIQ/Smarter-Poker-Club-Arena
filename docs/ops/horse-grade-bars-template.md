# Bars Template For A Horse Option Grade

Copy the section "The file" into the lane job's `BARS.md`, fill it in, run the check, and only then hash it:

```
node scripts/ops/horse-grade-bars-check.mjs <job>/BARS.md      # exit 0 CLEAN, 1 flagged, 2 not checked
shasum -a 256 <job>/BARS.md > <job>/BARS.sha256                # after CLEAN, before any option code and any window hand
```

Why this exists. On 2026-12-24 the one grade of `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` failed a single value bar on a one-day window: "realised - 2 SE > 0" read +0.313 +/- 0.211 where seven fresh days read +0.751 +/- 0.095. At one day that bar passes a right price about four times in five. The bars had fixed the window for the count minimums and never asked what the bar's chance of passing a right option was (`docs/horse-root-causes.d/a-one-day-bar-failed-a-right-price-one-time-in-five.md`). The answer to a short window is a longer window, never a looser bar.

What the check reads. Four kinds of line, anywhere in the file. Everything else is yours to write as the lane's briefs require (disclosure of what was seen, both actions priced on the same decisions, halves, the known-card control, the cost bar, the one-owner pair read one seed at a time).

- `- Window: days <n>; <why this length>`: the planned window in whole days. One line.
- `- Minimum: <what is counted> <n>; <why>`: a count below which the job refuses to grade (exit 6, nothing consumed). At least one.
- `- Bar <id> (<kind>): <the bar>`: every bar, with its kind: `value` (a mean and its standard error, "mean - k SE > threshold"), `count`, `identity` (0 differences), `no-harm`, `report` (printed, no bar).
- `- Power: bar <id>; effect <e>; se-per-day <s>; days <n>; k <k>; [threshold <t>;] chance <c>; from <where e and s were measured>`: one for every `value` bar. `effect` is the true mean a RIGHT option has, measured on development hands the grade will never read; `se-per-day` is one day's standard error of the bar's own quantity on such hands; `chance` is pasted from the tool.

- `- Hidable: bar <id>; hide <bb>; from <the known ground it was measured on>; checked by scripts/ops/horse-hidable-bias.py on a MET`: one for every `value` bar. `hide` is the largest error the bar's instrument can carry unseen: 0 when both actions are realised chips or exact on known cards; for one estimated line, |predicted minus realised| + 2 standard errors where that line really was played, in the same game, street and hand class; for two, |the difference of their errors| + 2 x the root of the summed squares.

What the check flags: a `value` bar with no Hidable line, one that does not name the check, or a planned effect that does not exceed what the instrument can hide; a `value` bar with no Power line; a chance under 0.90 at the planned window (with the days it needs); a stated chance that is not what the arithmetic gives; a Power line planned on another window than the file's; no Window or no Minimum line; an effect or standard error with no stated source. A file it cannot read is "NOT CHECKED", never clean.

How to fill a Power line. Measure the bar's quantity day by day on development hands (the pinned build, hands before the window), take the mean of the daily standard errors, and state the effect a right option is expected to show (not the best day). Then, with the planned window:

```
$ node scripts/ops/horse-grade-bar-power.mjs --bar B5 --effect 0.70 --se-per-day 0.24 --days 1 --floor 0.9
B5: at 1 day (SE 0.240) it passes a true +0.7 with chance 0.820 (under 0.9: 2 days needed)
$ node scripts/ops/horse-grade-bar-power.mjs --bar B5 --effect 0.70 --se-per-day 0.24 --days 3 --floor 0.9
B5: at 3 days (SE 0.139) it passes a true +0.7 with chance 0.999
```

After the grade. A MET is not enough when its instrument estimated a line that was not played. The job writes `hidable-input.json` beside its verdict (every valued decision with its game, street, change, hand class and which lines were estimated; the known ground of those lines, and whether their prices were corrected not at all or on earlier hands only: `groundFit`), and the lead runs, before any review:

```
python3 scripts/ops/horse-hidable-bias.py check <job folder>     # exit 0 only for a MET that is SHOWN; it reads finished grades only
```

SHOWN: the effect exceeds what the instrument can hide and is above 0 by more than 2 standard errors. Not shown, or no `hidable-input.json`: watch-only at most. A class with fewer than 30 rows of known ground of its own is never judged on a wider pool: on 2026-12-25 a pool that was 78% strong hands hid a 13.7 bb error on weak ones. `python3 scripts/ops/horse-hidable-bias.py cites <lane folder>` lists the new jobs that do not name the check. Exits and the input format are in the head of the script.

Choose the window from the weakest bar, state the minimum counts that window is expected to give (a count far under the expected one means a day was thin: the job waits a day rather than grade on it), and paste the tool's line under the Power line it justifies. For a threshold other than 0, pass the tool `effect minus threshold`.

## The file

The numbers below are the measured ones of the big-blind call option's successor grade (lane `succ27/B`, 2026-12-24); replace every line.

```
# BARS: <option>, <which grade of which build> (<worker>, <lead>)
Written <date> Chicago, BEFORE any option code and before any hand of the window exists. One build, one grade. A fail is recorded as a fail.

## Disclosure: what I have seen
- <every run, pull and day already opened; they never grade this option>

## Window
- Window: days 3; the weakest value bar (B5) needs 2 days for a chance of 0.90 and has 0.999 at 3; START is the first Chicago midnight after the pin
- Minimum: graded changes 3000; one day gave about 1,700 (three days about 5,000): under 3,000 a day was thin and the job waits a day
- Minimum: really played calls at the node 7500; one day gave 2,883: the standard error of B5 is measured on these calls

## Bars
- Bar B0 (identity): flag off against the pinned main, 0 differences on every decision of the window
- Bar B3a (value): the changed decisions, on minus off, mean - 2 SE > 0, both halves
- Bar B5 (value): the really played calls weighted to the added calls, realised mean - 2 SE > 0
- Bar B6 (no-harm): a 20+ bb stack calls an all-in under 3 bb, 0 folds
- Bar B9 (count): not passive, at least 70% of changes are calls or raises
- Bar B12 (report): by-day table of B5, printed, no bar

## Power (stated before the window; pasted from scripts/ops/horse-grade-bar-power.mjs)
- Power: bar B3a; effect 0.88; se-per-day 0.05; days 3; k 2; chance 1.000; from bbcall24 grade run of Dec 23 (B3a +0.883 +/- 0.028 on one day, n 1,683; one-day standard error rounded up)
  B3a: at 3 days (SE 0.029) it passes a true +0.88 with chance 1.000
- Power: bar B5; effect 0.70; se-per-day 0.24; days 3; k 2; chance 0.999; from succ27/b/an3.txt (Dec 16 to Dec 22, 19,014 calls: seven-day mean +0.751, daily standard errors 0.19 to 0.27)
  B5: at 3 days (SE 0.139) it passes a true +0.7 with chance 0.999

## What the instrument can hide
- Hidable: bar B3a; hide 0.31; from the really played calls of Dec 16 to Dec 22 (priced minus realised, by band, the worst band); checked by scripts/ops/horse-hidable-bias.py on a MET
- Hidable: bar B5; hide 0; from nothing estimated (realised chips on both sides); checked by scripts/ops/horse-hidable-bias.py on a MET
```

## What the check does not do

It does not judge whether the stated effect is honest, whether a bar is the right bar, or whether the minimum counts are enough for bars that are not of the mean-and-standard-error form. It reads no lane data. The lead still reads the file.
