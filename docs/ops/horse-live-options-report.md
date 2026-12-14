# Weekly report: every Horse option that is on

Read-only. One page, ranked worst first, for **every** option that is on now: the decisions it changed on real hands,
what they were worth from the changed decision on, with and without the top person, and a verdict. It never changes a
switch.

```
# 1. the replay path (about an hour on the Mac for 14 days; one replay at a time, nice -n 10)
GUARD_PSQL=<read-only psql command> bash scripts/ops/horse-live-options-replay.sh --since <ISO> --out <dir> [--cache <dir>]
# 2. the page
node scripts/ops/horse-live-options-report.mjs [--until ISO] --replay-root <dir> --replay-since <ISO> \
     [--cache dir] [--save-bundle file] [--from-json bundle] [--json]
```

## Why

An option is switched on by a grade and was then never measured again. The daily guard looked only at options switched
on in the last 14 days. On December 11, 2026, 56 of the 77 options that were on had written no per-hand record in 28
days: most are not in the engine's per-hand record registry at all, so nothing could say what they do on fresh hands.
Root cause: `docs/horse-root-causes.d/an-option-switched-on-by-a-past-grade-was-never-re-measured.md`.

## How each option is judged

The valuation is the option guard v2's (`docs/ops/horse-option-guard-v2.md`). Two layers:

- **Records**: the engine's per-hand records over the last 7 and 28 days, and the period before each for the trend.
- **Replay**: `horse-live-options-replay.sh`. Stage A replays every captured Horse decision of every people hand in the
  window once, with the switch rows exactly as production holds them. Stage B, per option, takes the decisions where
  one of the option's acted receipts fired and replays only those with the option forced off. This covers the options
  that keep no per-hand record.

The page says for each option which layer judged it (`records`, `replay`, `records + replay`) or, when neither could,
why in plain words:

- it changed no decision against people in the window;
- it changed decisions but none could be valued (multiway, no shown range for the opponent, the live hand took neither
  arm);
- it declares no acted receipt, so the replay cannot find where it acts.

The first line of the page counts each group.

## Verdict

The lane rule, unchanged: ROLLBACK-CANDIDATE at 2 standard errors below zero over at least 30 valued changed decisions
against people, with all people or without the top person; WATCH at 1 standard error over at least 30 or 2 on fewer;
OK otherwise; NOT JUDGEABLE with the reason.

A ROLLBACK-CANDIDATE is a candidate. The lane lead decides; the report changes nothing.

## Running it weekly

It is not scheduled (CLAUDE.md 10.85). The lane lead schedules it. Keep the output and the bundle in the evidence
folder (`/Volumes/SmarterArchives/agent-evidence/horse-live-options/`); the bundle holds user ids and showdown cards.

## Limits

Those of the option guard v2, and: the replay runs the code of the checkout it is run from, so run it from current
`origin/main`.
