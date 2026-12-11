# Option guard v2

Read-only. It answers one question for a Horse option that is switched on: on real hands, what were the decisions it
changed worth, from the changed decision onward? It reports; it never changes a switch or a decision.

```
node scripts/ops/horse-option-guard.mjs --v2 [--until ISO] [--days 14] [--cache dir] [--save-bundle file]
     [--from-json bundle] [--replay-root dir] [--json [--decisions]]
```

Without `--v2` the first guard runs exactly as before (`docs/ops/horse-exploit-alarm-and-option-guard.md`).

## Why a second version

The first guard valued a change only when the action the option replaced was a fold, and only when the hand's record
pointed at one decision. On December 10, 2026 it could not judge 13 of the 22 options switched on in the previous 14
days: bluffs (check to bet), raises, preflop changes and every change where the Horse acted twice with the same action.

## What it values

For each changed decision, one arm is what the live hand played and the other is estimated:

- **The played arm** is the Horse's chips from the decision on (returned minus invested, plus what it had invested
  before the decision), in big blinds, luck-adjusted with `ca_hand_facts.ev_net_bb` when the hand had an all-in.
- **The other arm** is estimated by `scripts/ops/horse-option-guard-price-lib.mjs`:
  - a fold is worth 0 from there;
  - a call is `equity x (pot + call) - call`;
  - a check is the Horse's equity in the pot when the check ends the street, otherwise it is weighed with how often
    this opponent bets when checked to;
  - a bet, raise or all-in is `fold share x pot + (1 - fold share) x (equity x pot if called - chips added)`.
- **Equity** is the Horse's own cards on the actual board against **that opponent's own called-and-shown hands** of
  the same game, street, line (bet, raise, call, check) and size cell. Each shown hand is placed on this board at its
  board-relative strength. Exact on the river and turn; a fixed seeded sample of run-outs before. When he has fewer
  than 10 shown hands in the cell it is filled up to 10 with a prior: the mean over the other players of the same
  group, each player counted once, refused when fewer than 4 players have the cell. Fold and bet frequencies follow the
  same rule on counts.
- The value of the changed decision is ON minus OFF.

Every estimate assumes no further betting after the line. That is stated in each decision's `model` field.

## Where the changed decisions come from

Two layers. The output says which one judged each option.

1. **Records** (`ca_horse_hand_receipts`): the engine's per-hand record `option:from>to`. When the engine also wrote a
   decision pointer (`ca_horse_hand_receipt_decisions`, migration 20261211153116) the record names its decision
   exactly. Older records are located by the legality of the replaced action; what stays ambiguous is counted and not
   valued. A record never carries a size.
2. **Replay** (`scripts/ops/horse-live-options-replay.sh`, read with `--replay-root`): one replay of every captured
   Horse decision with production as it is finds where each option acted (its acted receipts in
   `scripts/ops/horse-option-acted-receipts.json`); those decisions are replayed again with the option forced off. The
   replay names the decision exactly and knows the replaced action and, for a wager, its size. A change of size only
   is a changed decision. When the live hand played the off arm (the option was not yet on, or the live draw fell
   differently) the decision is valued with the sign turned, so the figure is still ON minus OFF. When the live hand
   played neither arm the decision is counted as `neither` and not valued.

## Which bet-read record the replay reads

A live engine worker's per-player bet record is memory only: it is rebuilt at every engine boot from the 72 hours
before it. A replay that reads every hand since its history began sees a record the live Horse never had, and shows
changed decisions that did not happen (9 of 40 "added calls" on December 11, `docs/horse-root-causes.d/the-replayed-bet-read-record-never-restarted-with-the-engine.md`).
The replay path restarts the record at the engine's boot instants (`--betread-boots`) and refuses to run without them.
Every page prints which record its replays read; a page that says "the LONG record" is not to be read as the result.

## Verdict

- **ROLLBACK-CANDIDATE**: the valued changed decisions against people are below zero by more than 2 standard errors
  over at least 30, with all people or without the top person (the person in most of the option's changed hands).
- **WATCH**: below zero by more than 1 standard error over at least 30, or by more than 2 on fewer than 30.
- **OK**: otherwise.
- **NOT JUDGEABLE**: nothing could be valued against people; the reason is printed in plain words.

When both layers valued something the verdict is the worse of the two. The layers read the same hands: they are two
readings, never two samples to add. Decisions against Horses are reported apart and never set the verdict.

The standard error holds the spread between decisions and each estimate's own variance.

## What it cannot do (read before quoting a number)

- It estimates one line with no further betting. It does not solve the hand.
- A multiway spot is never priced as heads-up: the decision is counted, not valued (unless the replaced action is a
  fold).
- A hi-lo game (plo8) is refused, never priced as a high-only game.
- A player's record is kept per game. A thin record leans on the each-player-once prior of the same game.
- The preflop strength of a holding is a seeded sample. Preflop figures are rough.
- The replay runs today's code on old hands. A decision the engine of that day made differently shows as `neither`.
- The replay finds where an option acted from the base arm's three seeds; a decision the option would change only under
  another random draw is not seen.
- Tournament decisions are valued in big blinds of chips, not in prize money.
- An option that declares no acted receipt cannot be found by the replay.

## Speed

The first live run did not finish: three quarters of the time went to the five-card evaluator. It now reads two tables
filled from that same evaluator (every one of the 2,598,960 five-card hands returns the same value), and the prior
lookups use an index instead of scanning the whole store. Pricing 19,312 showdown hands and 1,099 record hands went
from a projected half hour to about two minutes on one core. No estimate changed.

## Files

- `scripts/ops/horse-option-guard.mjs` (`--v2`), `horse-option-guard-v2-lib.mjs`, `horse-option-guard-v2-io.mjs`,
  `horse-option-guard-price-lib.mjs`
- `scripts/ops/horse-live-options-replay.sh`, `horse-option-guard-replay.sh` (`--pull-only`, `--all-games`,
  `--tournaments`), `horse-option-guard-replay.py` (`mkjob --base`)
- Tests: `tests/unit/horseOptionGuardV2.test.ts`; laws `tests/the-exploit-alarm-and-option-guard-only-read.law.test.ts`,
  `tests/a-hand-records-which-horse-option-receipts-fired-in-it.law.test.ts`,
  `tests/a-receipt-names-the-decision-it-changed.law.test.ts`

A saved bundle holds user ids and cards shown at showdown. Keep it in a local evidence folder, never in the repository.
