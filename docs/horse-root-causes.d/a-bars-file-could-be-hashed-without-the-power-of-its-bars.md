---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/unit/horseGradeBarsCheck.test.ts]
---

### A Bars File Could Be Hashed Without The Power Of Its Bars (harden28, 2026-12-24)

- Symptom: the same grade as `a-one-day-bar-failed-a-right-price-one-time-in-five.md`: a one-day window, a value bar ("realised - 2 SE > 0") that passes a right price about four times in five at that length, and a right option recorded Evidence NOT MET. #14225 wrote the arithmetic as a command (`scripts/ops/horse-grade-bar-power.mjs`) and left its own gap open: nothing read a bars file, so stating a bar's power before choosing a window stayed a habit of whoever wrote the bars.
- Why and how it got there: a lane bars file is free text, written once and hashed. Its window was sized for the count minimums (1,000 changes, 1,000 calls), which a single day met; the standard error of the bar's own quantity at that length was never set against the effect a right option shows. A tool that can answer the question does not make anyone ask it: the hash step took whatever the file said.
- Fix: the question is part of writing the bars. `docs/ops/horse-grade-bars-template.md` is the form of a bars file: a Window line, Minimum lines, every bar with its kind, and for every value bar a Power line (the effect of a right option, one day's standard error, the planned days, the chance pasted from the tool, and where the two numbers were measured). `node scripts/ops/horse-grade-bars-check.mjs <BARS.md>` is run before the hash: it recomputes each chance and flags a value bar with no Power line, a chance under 0.90 at the planned window (with the days it needs), a stated chance that is not what the arithmetic gives, a Power line on another window, a missing Window or Minimum line, and numbers with no stated source. Exit 0 clean, 1 flagged, 2 not checked. A file in the older free form is read by its bar ids: every id on a line that speaks of a standard error needs a Power line.
- Guard: `tests/unit/horseGradeBarsCheck.test.ts` (the template is clean and its pasted lines are the tool's output; the measured case is flagged at one day, 0.820 with 2 days needed, and clean at three; a smaller effect is flagged with the days it needs; each defect of a Power line is flagged by name; the free-form bars of the failed grade are flagged on B5; an unreadable file is "not checked" and exits 2; the command's three exits and its refusal of unknown arguments).
- Gap (open): the check is run by the lead; a lane bars file lives outside the repository and nothing refuses a hash made without it. The grade guard of the lane (`lead21/tools/grade-guard.sh`) could refuse a job whose bars file does not pass; that is a lane tool, not changed here.
- Gap (open): the check reads what the file states. Whether the stated effect and standard error are honest is the lead's reading; the "from" field only has to exist.
- Gap (open): only bars of the form "mean - k SE > threshold" have their power computed. Ratio bars, coverage bars and one-owner pair bars are listed by kind and not checked.
