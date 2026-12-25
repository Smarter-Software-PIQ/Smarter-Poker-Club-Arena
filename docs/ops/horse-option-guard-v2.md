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

For each changed decision, BOTH arms are valued by the same estimator (since Dec 11, after verify19's check):

- An arm that folds is worth 0 from there. When the replaced (OFF) action is a fold, the played arm is its realised
  result: the Horse's chips from the decision on, luck-adjusted with `ca_hand_facts.ev_net_bb` when the hand had an
  all-in. Both arms are then real numbers.
- Otherwise the played arm and the replaced arm are both estimated by `scripts/ops/horse-option-guard-price-lib.mjs`.
  The realised result of the played arm is kept in the decision's `onRealised` field, never mixed into the value. The
  earlier version compared the realised played arm with an estimated replaced arm. With an estimator biased up for
  aggressive lines, that read every raise an option removed as a loss.
  - a call is `equity x (pot + call) - call`, against his shown betting range of that size;
  - a check is the Horse's equity in the pot when the check ends the street, otherwise it is weighed with how often
    this opponent bets when checked to;
  - a bet, raise or jam is priced on **his responses to that line type**: jam, raise (someone bet first) or bet,
    at its size. That is fold share x pot, plus call share x (equity x pot if called - chips added), plus re-raise
    share x (the Horse calls his pot-sized re-raise only when it pays, otherwise it loses its add). A re-shove over a
    jam is a call, because the Horse is all in.
  - the equity when he calls is taken against **his range continuing against that line**: his shown hands that called
    a jam, a raise or a bet of that size, kept apart by whether he had bet first on the street. It is never taken
    against his calls of other players' bets.
- **Equity** is the Horse's own cards on the actual board against that opponent's own shown hands in the cell. Each
  shown hand is placed on this board at its board-relative strength. Exact on the river and turn; a fixed seeded sample
  of run-outs before. When he has fewer than 10 shown hands in the cell, it is filled up to 10 with a prior: the mean
  over the other players of the same group, each player counted once, refused when fewer than 4 players have the
  cell. Response frequencies follow the same rule on counts.
- The value of the changed decision is ON minus OFF.

lineValue prices a line as if nothing were bet after it (and after the re-raise branch). On known ground that
missed on every line type but preflop checks. So the **play after the line is measured**: his bets, checks and raises
on the streets to come, and the Horse's own policy answering them.

- **Known ground** is the replay's base hands: every Horse decision against one person that really took a line.
- **The continuation term** is the realised result minus the no-further-betting estimate. It is kept per pot big blind,
  as a ratio of sums, in cells of game family (Hold'em / Omaha), street, line and the Horse's strength band on that
  board (equity against a random holding: under 35%, 35-50%, 50-65%, 65% and up). A cell with fewer than 30 decisions
  falls back to the same cell without the strength band.
- **Cross-fitted.** The hands are split in two halves by their id, and a hand is valued, and calibrated, with the half
  it is not in.
- **Both arms get the term** of their own line (a fold is 0: nothing follows it).
- **No extrapolation.** A state with fewer than 30 known decisions in both its cells is not valued
  (`no measured play after <line> in this state`): the guard never carries the play after a line into states the
  Horse never reached with it.
- **What the term is not.** It is measured on the lines the Horse really took, in the states where it took them, so it
  is an average over those states. A replaced line in a state the Horse reaches with it only rarely is valued with the
  average of its cell. Each decision's `model` field names the cell and its n.

## Calibration gate

The gate asks for an error within one standard error, so it says how likely a bias is, not how large one could be: a noisy estimator passes easily. On PLO4 / PLO5 hands of 2026-12-08 to 2026-12-21 the preflop lines passed at +1.8 +/- 4.5 bb (raise, n 504) and -3.4 +/- 4.4 bb (call, n 582), which still leaves room for 17.8 bb between a raise and a call (the difference of the two errors plus two standard errors of it). A preflop gain smaller than that figure is not shown by this page, whatever its own standard error (sweepC, 2026-12-25). `scripts/ops/horse-hidable-bias.py check <finished grade>` makes that comparison per game, street, change and hand class; a MET that does not pass it is watch-only at most.

Before any verdict, the estimator (with the measured play after the line) is checked on known ground. Known ground is every Horse decision against one person
that really took a line (call, check, bet, raise, all_in; preflop kept apart), in the replay's base file of people
hands. The check is predicted minus realised, in big blinds per decision. A line type is **calibrated** when that mean
is within 1 standard error of zero over at least 30 decisions. The page prints it before the measured play after
the line and after it, by street, and counts the decisions with no measured continuation.

A changed decision whose estimated arm (OFF or ON) is an uncalibrated line type is not valued. Its reason reads
`estimator uncalibrated for <line> (predicted minus realised ...)`. An option is NOT JUDGEABLE when more than half of
its changed decisions need an uncalibrated line, because what is left is not the option. It is never
ROLLBACK-CANDIDATE when any of them do (at most WATCH). Every page prints the calibration table with n, by street.
Without a known-ground file every estimated line is uncalibrated.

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

- **ROLLBACK-CANDIDATE** (lead-19 rule, Dec 11) requires all of the following:
  - The valued changed decisions against **all people** are below zero by more than 2 **full** standard errors over at
    least 30 decisions.
  - Either the arm without the top person agrees in sign with n >= 10, or the page says plainly that the result
    **RESTS ON ONE PERSON**.
  - The arm without the top person alone can raise an option to WATCH, never higher.
- **The full SE** is bootstrapped (50 draws) for every option the decisions-only SE makes a candidate. In each draw:
  - every hand gets a Poisson(1) weight from its id;
  - every response count is redrawn;
  - the shown ranges, response rates and measured play after the line (cross-fit kept) are refitted;
  - the option is valued again.

  The full SE is the larger of the bootstrap spread and the decisions-only SE: it is never narrower than what the
  decisions themselves say. The page says which SE each candidate used.

- **WATCH**: below zero by more than 1 standard error over at least 30, or by more than 2 on fewer than 30.
- **OK**: otherwise.
- **NOT JUDGEABLE**: nothing could be valued against people; the reason is printed in plain words.

**Before a rollback candidate stands** (lead-19, Dec 11 6:50 PM), the guard also checks four things.

- **Out of sample by date.** With `--fold-cache <history day files>`, everything a hand is valued with comes from the
  other block of days: alternate 3-day blocks of UTC days for the response rates, the shown ranges and the measured
  play after the line. The calibration is reported on the judged window, each hand predicted from the other blocks.
- **Calibrated in its own spots.** For each estimated arm, the option's changes are spread over spot strata (game
  family, street, line, Horse strength band, position, board texture: paired or not, three of a suit or not). Against
  the dominant person, when he holds >= 50% of the changes, his own known decisions are used. Each arm's weighted
  predicted minus realised must be within 1 SE, with >= 30 known decisions in every stratum it uses. Otherwise the
  option is NOT JUDGEABLE (spot uncalibrated), and the page names the arm and the thin or failing strata.
- **Live check.** With the option on live, the live hand must have taken the replayed ON action. If it took the OFF
  action or neither on more than 20% of changes, the replay does not match live, the option is NOT JUDGEABLE by the
  replay, and the page says so with the counts. This is how a randomised mix shows up: such an option draws its action
  per decision, and the replay's majority of three seeds is not the live draw.
- **ON estimated beside ON realised.** For WATCH and candidates the page shows the ON arm as estimated beside the ON
  arm as the live hands really went.

**A change of size only** (the same line at two sizes) is valued only when both sizes are calibrated on their own:
predicted minus realised, on decisions where Horses really bet or raised that size bucket on that street, within 1 SE
over >= 30.

When both layers valued something the verdict is the worse of the two. The layers read the same hands: they are two
readings, never two samples to add. Decisions against Horses are reported apart and never set the verdict.

The decisions-only standard error holds the spread between decisions and each estimate's own variance, including the
variance of the measured continuation term it used.

## What it cannot do (read before quoting a number)

- It estimates one line with no further betting (one re-raise branch for bets and raises). It does not solve the hand.
- A line type that fails calibration is not used at all: options whose changes need it are NOT JUDGEABLE until
  the estimator for that line is fixed.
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
