# 2026-11-29 - Daily grade: the last seven days pooled, as a separate family of flags

The read-only daily Horse decision grade
(`server/src/benchmark/HorseDailyDecisionGrade.ts`, run by
`server/scripts/horse-daily-decision-grade.ts`) has a new last section, "Last 7
days pooled", built by `server/src/benchmark/HorseDailyDecisionGradePooled.ts`.
No engine code, option, registry or migration changes. No daily bar, flag rule
or validation bar moves, and every one-day table and number is the same to the
byte.

## Why

One day is thin. In the report for the window ending Nov 29, 2026, 5:00 AM
Chicago:

- 31 of 578 cash spot classes had the 10 decisions a row needs to be tested;
- one person was 85% of the graded cash decisions, so only 4 classes could be
  tested with that person excluded;
- the report's own Limits say a small real leak (about 1 to 2 bb per decision)
  cannot be told from luck in a day and flags only when a repeat day happens to
  confirm it.

From Nov 23 the daily rule (#12322) flagged nothing that survived. That can
mean there is no leak, or that one day has no power to see one. Pooling a week
is the cheap way to find out which.

## What the section is

It pools this run with the saved `REPORT-*.json` of the windows before it (the
`--out` folder, or `--pool-dir <dir>`): the newest windows that do not overlap
and start inside the 7 x 24 hours before this window ends. It reads those files
only. No statement is added and nothing is fetched again from production, so
the owner rule on people's cards is exactly the daily grade's.

For cash, tournaments and the range grade's G1 and G2 (each group only on the
days it passed validation on its own day) it shows:

1. Per spot class and per roll-up row: pooled n, hands, days, mean bb, SE,
   one-sided p and the share of the row's most frequent person over the pooled
   days.
2. The same with the most frequent person of the pooled days excluded, beside
   each row and as its own ranking.
3. A pooled mark per row, and a table of every pooled flagged, one-person and
   watch row.
4. "Horses against people over the pooled days, bb/100 by game and pool", with
   hand and hand-seat counts, labelled as results after rake and not graded
   mistakes.

The report header gains one paragraph that declares the pooled families apart
from the daily ones. A pooled mark changes no daily mark, and no daily mark
changes a pooled one.

## How a row is pooled

From each day's saved row: n, hands, total, the hand-clustered SE, the skewness
and (from this change) five moments of its hands.

- **mean** = total bb over the pooled days / decisions.
- **SE** = the hand-clustered SE of all the pooled hands as one sample around
  the pooled mean. It is exactly what the daily grade would compute if it were
  handed the seven days' hands at once (a unit test pins this to nine
  decimals). It comes from per-hand spread. It is not the spread of seven daily
  means.
- **Day-to-day dependence.** Hands of different days are different hands, so
  they are independent clusters of one sample. Nothing is averaged per day
  first, so a busy day weighs as its hands do. A level that moves between days
  (other opponents, an option switched) is counted as spread, which makes the
  pooled SE larger, not smaller. Two dependences remain and are handled apart:
  the same person coming back every day (the one-person rule, on the pooled
  share), and consecutive pooled windows sharing six of their seven days (a
  pooled flag, right or wrong, tends to stay for several reports: it is one
  finding, not several confirmations).
- **The test** is the daily rule's own code (`oneSidedP`, `applyFlagRule`):
  Student's t with the pooled degrees of freedom, the same skew correction,
  Benjamini-Hochberg at 5% across every row tested in its pooled family, the
  0.5 bb floor and the one-person rule (over 80% against one person over the
  pooled days: the row must clear the same bar without that person). There is
  no repeat-day way in.
- **One bar is stricter than the daily one**, none is looser: a pooled row is
  tested only from 30 hands (`POOL_MIN_HANDS`; the daily rule tests from 10
  decisions). A pooled family holds about a hundred rows of 10 to 20 hands (the
  classes too thin to test on any one day), and a call that wins one hand in
  three shows no win at all in 12 hands about once in 130 rows, which reads as
  a certain loss. A row under the floor shows "watch" at most.

Pooled families (each tested as one set): pooled spot classes of cash and
tournaments together; pooled roll-up rows; pooled range roll-up rows of the
groups on the days they passed; and each of those three with the most frequent
person of the pooled days excluded.

## What a report stores from now on (schema name unchanged, new optional fields)

- `moments` on a row where a hand carries more than one of its decisions: five
  sums over the row's hands. With them a later report can re-centre the row on
  a several-day mean exactly.
- `without` on each spot-class, roll-up and range roll-up row: the same row with
  each person it is against excluded in turn, by table alias. It gives the
  pooled row's most frequent person and the row without that person exactly.
- `people` on each section: graded decisions per person.
- `pooled`: the pooled section as printed (families, and the tested and marked
  rows).

All of it is aggregate, as before: no card, no hand id, people by table alias.

## How many days can be pooled, honestly

- A report written before the flag rule of Nov 28 holds no skewness. It is
  pooled only in the bb/100 table. In the archive today that is every report
  before the one for Nov 27 to 28, so the live section starts at **2 of 7 days**
  for the graded tables and reaches 7 of 7 with the report for the window
  ending Dec 4, 5:00 AM Chicago. The section says the count in its first line.
- A report written before this change holds no moments and no per-person rows.
  For such a day:
  - a row whose hands each carry one decision, or a one-hand day, pools exactly;
  - a row with a two-decision hand is pooled on its own saved spread from 10
    hands up, and that day is left out of the row below 10 hands ("days" then
    reads "pooled of present");
  - only that day's own most frequent person can be excluded, so a day with a
    different most frequent person is missing from the excluded tables (the
    section says on how many days the person could be excluded);
  - a row's most frequent person can be named only when it is that day's most
    frequent person. Otherwise the pooled share is an upper bound, shown as
    "<=", and a row over 80% that cannot be re-tested without the person shows
    "one person" and never flags.
    These limits age out: seven reports after this change every pooled number is
    exact.

## Expected false flags with no leak

Benjamini-Hochberg rejects anything in a family on about 5% of reports.
Simulated: 7 days of 257 classes a day (30 with 10 to 60 decisions a day, 40
with 3 to 9, 80 with 0 to 4, 107 with 0 or 1), a quarter of the hands carrying
two decisions, 1,000 windows per shape. False pooled flags per family per
report:

| shape of the results                                     | every day in the new format | six earlier-format days | the daily false-discovery bar alone, per day, same data |
| -------------------------------------------------------- | --------------------------- | ----------------------- | ------------------------------------------------------- |
| bell-shaped                                              | 0.08 (6.5% of reports)      | 0.07 (6.5%)             | 0.05                                                    |
| heavy-tailed                                             | 0.01 (0.7%)                 | 0.02 (1.7%)             | 0.01                                                    |
| call-shaped, winning one hand in three                   | 0.02 (1.4%)                 | 0.05 (4.1%)             | 0.10                                                    |
| call-shaped, winning one hand in four                    | 0.04 (3.8%)                 | 0.04 (3.9%)             | 0.31                                                    |
| lopsided, one hand in ten wins nine times the usual loss | 0.93 (61%)                  | 0.03 (3.2%)             | 3.2                                                     |

The last shape is the one the daily changelog already names as able to fool the
rule. Pooling cuts it from about 3 false flags a day to under 1 a report, and
the section's Limits still say to read a flagged row's hands. The bell-shaped
figure sits a little above the 5% design level (hands carrying two decisions
make the results a mix of two spreads); the 5% is a design level, not a
measurement.

Why the floor is 30 hands: with the daily floor of 10, the same simulation (300
windows) gives 0.37 false pooled flags per report for calls winning one hand in
three and 1.85 for one in four, nearly all in rows under 70 decisions.

## What pooling adds, and what it does not

Simulated with one planted class on top of the no-leak classes (300 windows,
call-shaped results winning one hand in three). "Daily" is the daily rule with
its repeat day, flagging the class on at least one of the seven days:

| leak, bb per decision | decisions a day | pooled flags it | daily flags it on some day |
| --------------------- | --------------- | --------------- | -------------------------- |
| 1                     | 10              | 5%              | 16%                        |
| 1                     | 20              | 21%             | 4%                         |
| 1                     | 40              | 64%             | 34%                        |
| 1.5                   | 10              | 17%             | 8%                         |
| 1.5                   | 20              | 67%             | 18%                        |
| 1.5                   | 40              | 98%             | 85%                        |
| 2                     | 5               | 3%              | 0%                         |
| 2                     | 10              | 54%             | 13%                        |
| 2                     | 20              | 97%             | 57%                        |
| 3                     | 5               | 37%             | 0%                         |
| 3                     | 10              | 97%             | 24%                        |
| 3                     | 20              | 100%            | 99%                        |

So pooling finds a 1.5 to 2 bb leak at 10 to 20 decisions a day about two to
four times as often as a week of daily reports, and it is the only way a class
with 5 decisions a day is tested at all. It does not reach a class with 3
decisions a day (under 30 hands in a week), a 1 bb leak needs about 40
decisions a day, and at 1 bb and 10 decisions a day neither view finds it.

## Evidence: the window ending Nov 29, 5:00 AM Chicago

The branch graded the same window as the archive's report (one read-only run,
written under the lane's work folder, never into the archive).

**The one-day report is unchanged.** With the pooled header paragraph and the
pooled section stripped, the branch's report is the archive's report line for
line, except the `Command:` line, which prints the `--out` path (485 lines
each, one differing line). The archive's report was written by origin/main
`da0b17fbad7e`, the commit this branch starts from.

**Pooled with the archive's files (what the daily run will print): 2 of 7
days.** 12 spot classes, 24 roll-up rows and 32 range roll-up rows tested. No
pooled flag, no "one person".

**Pooled with seven days of flag-rule reports** (the lane's saved re-runs of
Nov 23 to 27 from #12322, the archive's Nov 28 and this run; saved JSON only):
7 of 7 days, 16,877 hands.

| family                                  | tested | flagged | one person | watch |
| --------------------------------------- | ------ | ------- | ---------- | ----- |
| pooled spot classes                     | 56     | 0       | 0          | 10    |
| pooled roll-up rows                     | 78     | 0       | 0          | 9     |
| pooled range roll-up rows               | 93     | 1       | 0          | 2     |
| spot classes, top person excluded       | 10     | 0       | 0          | 3     |
| roll-up rows, top person excluded       | 40     | 0       | 0          | 6     |
| range roll-up rows, top person excluded | 79     | 1       | 0          | 2     |

- **The one pooled flag**: range grade G2, `plo4 tournament | preflop | fold`:
  +0.68 bb per fold, SE 0.11, 69 decisions in 60 hands over 3 of the 4 days it
  was present on days G2 passed, p < 0.0001, at most 59% one person. It is the
  same row the daily rule flagged once as a repeat day on Nov 26. It also flags
  in the person-excluded family (WooWoo plays no tournament hand in it).
- **No pooled spot class and no pooled roll-up row flags**, in cash or in
  tournaments. Of 42 tested cash spot classes only 4 have a positive mean.
- The strongest cash row is `plo5 table | preflop | facing open | call |
preflop bottom 40%`: +4.42 bb per call, SE 1.88, 191 decisions in 189 hands
  over 7 days, p 0.0099, 93% WooWoo. It needs p <= 0.0009 to clear the bar
  among 56 rows, so it is "watch". Without WooWoo 14 decisions are left (+3.91,
  SE 4.08).
- The strongest tournament row is `nlh tournament | preflop | facing open |
call | preflop bottom 40%`: +1.86 bb per call, SE 0.81, 85 decisions in 72
  hands, p 0.013, at most 34% one person: "watch".

So the week agrees with the days: outside the one range-grade fold row, the
quiet of the daily reports from Nov 23 is not a lack of power at the sizes the
table above covers.

## Tests

`server/src/benchmark/HorseDailyDecisionGradePooled.test.ts` (new, 23 tests):
one day pooled is that day to the p-value; new-format days pool to exactly the
week graded at once; earlier-format days (one decision a hand, single-hand
days, two-decision hands from 10 hands, thin days left out); which windows are
pooled; a report without skewness is bb/100 only; a range group only on the
days it passed; a 1.5 bb leak that no single day flags is flagged over seven
days; the 0.5 bb floor and the 30-hand floor; the one-person rule over the
pooled days, exact and as an upper bound; the person-excluded tables; the
no-leak simulation in both formats (three shapes); what is stored is aggregate.
All of these fail on the code before this change (the module did not exist).

Two pins guard the one-day report. The one-day flag results on seven fixed
rows (p-values to 14 decimals, marks and family counts): the expected numbers
were produced by running origin/main `da0b17fbad7e` on those rows, so the test
fails if the daily rule ever moves. And the report rendered without the pooled
section is the one-day report to the byte once the pooled paragraph and section
are stripped.

No new law test, so no `docs/laws.d` entry.

## Side notes, not changed here

- The archive's reports for Nov 23 to 27 predate the flag rule, so the daily
  run cannot pool them. The lane's re-runs of those windows exist as saved JSON
  outside the archive; pointing `--pool-dir` at a folder holding them would
  give 7 of 7 days at once. That is the lead's call, not made here.
- `dailygrade-auto.sh` needs no change: the section reads the `--out` folder.
