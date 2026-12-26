# holdemTournamentShortStackAndBountyIsPriced: Authority For The Live Switch

**State: OFF.** Evidence NOT MET: default OFF (ships dark at `shadow` cap; read strictly `=== true`); offline league grade and real-card replay are pending. Registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql`.

## What It Does

Single-board 2-card No-Limit Hold'em tournaments (MTT, PKO, mystery bounty, SNG, Spin, heads-up; never All-In-Or-Fold; `server/src/engine/HorseHoldemTournamentShortStackBounty.ts` wired into `HorsePreflop.ts`, `HorseHoldemTournamentAllInCall.ts`, and `HorseLogic.ts`):

1. **Retires Static `jamCallThresh` Across ALL Seats (`<= 25 bb`)**: replaces the static `jamCallThresh = raises >= 2 ? 0.85 : 0.72` blanket bar across blind AND non-blind seats with exact deterministic `EV(fold, call, jam)` using the precomputed `169 x 169` equity table, seat + own-record opener width, fold-to-jam curve, pot odds, SPR realization, squeeze/overcall/wake-up behind, live PKO-weighted ICM bubble factor, and covered bounty chip overlay, restoring the missing tournament call branch and non-blind jam-best spots.
2. **Exact PKO / Bounty All-In EV + Continuous Tight-Jammer Width Shrinkage + PKO-Weighted Bubble Factors**: adds `bountyChipValue` via `IcmModel.bountyChipEquivalence` to `HorseHoldemTournamentAllInCall.priceAllInCall`, continuously shrinks tight-jammer ranges (`K = 12`, floor `0.40`) from recency + lifetime open-width reads, and computes PKO-weighted bubble factors `1 + (BF - 1) * payoutWeightOfPools` instead of returning `null` / `'unknown'`.
3. **EV-Priced Light 3-Bets & Squeezes vs Tight Openers**: replaces the hard `!tightOpener` block in `HorsePreflop.ts` with deterministic EV pricing conditioned on recency + lifetime `raiserFoldTo3Bet` (shrunk toward break-even so unread tight openers never fire, while evidenced high-fold tight openers are exploited cleanly).

Zero `Math.random()`, zero `Date.now()`, zero unshown opponent hole cards, zero player-identity keys. Byte-identical when OFF.

## Prior anchor

- Baseline: equilibrium seat-and-depth opening/shoving/calling ranges (`HorseHoldemTournamentAllInCall`, `HorseHoldemTournamentRaiseDefence`), break-even 3-bet fold threshold `risk / (risk + pot)`, and chip-EV / ICM bubble-factor showdown EV.
- Population weight: tournament preflop raise-defence priors (`HorseHoldemTournamentRaiseDefencePriors.data`) and Nash push/fold equilibrium ranges, weighted by prior strengths `K = 12` (tight-jammer shrinkage) and `K = 6` (light 3-bet fold-to-3-bet shrinkage toward break-even).
- Own record: each opponent's recency-blended + lifetime public RFI / VPIP / fold-to-3-bet counts scale opener width, jammer width, and fold equity continuously; unread opponents default strictly to the conservative anchor (zero speculative light 3-bets when unread).
- No unshown cards: only public preflop actions, public stack/bounty/payout context, and the deciding Horse's own two hole cards are read.

## Replay

- Replay: NOT RUN (the committed audited-decision scorer was not run for this option; the lane real-hand replay of 2026-12-09 is the paragraph below)

Lane real-hand replay 2026-12-09 (PLO lead-17 worker nlh-decisions; bars hashed before, sha256 ab0f21b7149f0a102ab548682970bed2f322fb11a7e03c77bb3959715feb7982; origin/main 1cc72a366f; 43,879 recorded Horse decisions of has_human NLH tournament hands 2026-11-20..12-09, own cards known, opponent memory as of each decision; chips from the changed decision on with both real hands, 70% realisation for a call with play left, measured call frequency of the raiser's real hand tier against a jam; chip EV only, the replayed node carries no stacks or payouts). 6,370 changed decisions, all preflop; +0.200 +/- 0.052 bb per graded change overall (n 4,223) but the lane grade FAILED against people: -0.612 +/- 0.211 bb (n 284, 29 people), -1.688 +/- 0.238 if a person always calls a jam; the big blind at 12-22bb jams 71% of hands with it on; decide-time p99 5.4x off.

## Guards

- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`

## Off Status

- Off status: dead. Its real-hand grade failed against people: -0.612 +/- 0.211 bb a change (n 284, 29 people). Read the pooled priors; a successor reads the people table under a new name.
