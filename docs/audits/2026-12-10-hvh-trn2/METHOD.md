# HVH-TRN2 — independent audit of real No Limit Hold'em tournament Horse decisions (METHOD, pre-registered)

Auditor: audit-trn2 (independent). Written 2026-12-10 before any decision is judged; its sha256 is recorded in LOG.md
before judging starts. Nothing below is changed after judging starts; any deviation is listed in the README as a
deviation with its reason. The auditor reads no Horse option code, authority file, bar, grade or other worker folder,
does not look at which decisions any option changes, and scores no option.

## 1. Population and window
- Real production hands, `hand_history.game_variant = 'nlh'`, `tournament_id` not null, `created_at` in
  [2026-12-01 06:00Z, 2026-12-10 06:00Z) = Dec 1-9 Chicago time. Formats from `tournaments`: MTT (regular), PKO,
  fixed bounty, mystery bounty, satellite (MTT or SNG with satellite_seats>0 or satellite_target_id), SNG, Spin.
- Export sample (read-only): every hand with a person (`has_human`), every SNG/Spin hand, plus a deterministic 1-in-N
  hash sample of the rest (N fixed at export time and recorded in LOG.md; chosen only for volume).
- A decision = one Horse voluntary preflop action (`origin = 'horse_policy'`, action in fold/check/call/raise/all_in,
  stage preflop) with a `publicNode`. Game state per decision is that action's `publicNode`
  (pot, toCall, currentBet, minRaiseTo, maxRaiseTo, legalActions, seats=[seat, behind, streetCommitted,
  handCommitted, ante, -, flags bit0=folded], tournamentStage). `players[].stack` is END-of-hand stack and is used
  only for realised results. Start stacks = behind + handCommitted on the hand's first publicNode.
- Horse = `profiles.is_horse`. Person = any other user. Horse hole cards: `ca_hand_facts.hole_cards`.
- Street scope: PREFLOP only (all strata asked for are preflop spots). Postflop decisions are not in the pack.

## 2. Strata (primary stratum by first match; tags are cross-cutting)
Effective depth D = min(hero start stack, largest start stack among other live players) / big blind.
- FJ  facing a jam or re-jam: the last wager hero faces was made by a player now all-in, or calling covers hero's
      whole stack against a single all-in raiser.
- FRB facing one non-jam raise, hero in SB/BB, D <= 25.
- FR25 facing one non-jam raise, other positions, D <= 25.
- FR40 facing a non-jam raise (open or 3-bet+), 25 < D <= 40.
- FRD facing a non-jam raise, D > 40.
- FI15 first in (nobody has entered voluntarily), D <= 15.   FI25 first in, 15 < D <= 25.
- Tags: HU (2 players dealt), 3H (3 dealt), SAT (satellite and playersLeft <= 2 x seats), PAY (ICM-relevant:
  playersLeft <= 2 x spotsPaid, or finalTable, or nearBubble/inMoney), PEOPLE (a person is live in the hand at the
  decision), PKO / BOUNTY / MYSTERY, format.
- Selection for judging: target ~5,000 judged decisions. Every eligible decision tagged PEOPLE, HU, 3H, SAT or PAY is
  taken first; the rest is filled per primary stratum toward quotas FJ 900, FRB 1000, FR25 600, FR40 600, FRD 600,
  FI15 800, FI25 500, in sha256(hand:seat:k) order. Decisions outside the strata (e.g. BB checking an option,
  first-in deeper than 25 bb, limped pots) are not judged and not in the pack.

## 3. Verdict rule
For every legal action — fold, check/call (a first-in call is a limp), raise to each grid size, all-in — compute EV
given the Horse's ACTUAL two cards against the opponents' measured ranges (section 4). Best = max EV.
- CORRECT (cls ok)   EV(recorded) >= EV(best) - tol.
- MISTAKE (cls bad)  EV(recorded) <  EV(best) - tol; `better` = kinds of every action whose EV exceeds EV(recorded)+tol.
- UNJUDGED           inputs missing; reason recorded: cards_unknown, multiway (2+ voluntary entrants before hero),
                     mystery_active (mystery bounty after activation), icm_field_missing (ICM-relevant and the field's
                     stacks could not be rebuilt), range_cell_refused (no cell at any fallback level), no_public_node.
- tol (bb) = max(0.5, 0.05 x pot after hero calls, in bb). EV is in bb (ICM nodes: $ converted at the field's
  average $ per chip; section 6).
- Raise grid (raise-to, bb): minRaiseTo; 2.2, 2.5, 3 bb when unopened; 2.2x, 3x currentBet when facing a raise;
  the recorded size; all-in (maxRaiseTo). Only legal, distinct sizes below all-in are kept.
- Recorded action words as scripts/hvh48-audit-nodes.py word(): an all-in that cannot raise is a call.
- Folded-card limit: Horse cards are known for all continues but only ~40% of folds facing a raise and ~3% of
  first-in folds; unknown-card folds are UNJUDGED and counted. The judged fold set is therefore a selected subset
  (reported, not corrected).

## 4. Opponent ranges (measured, each player counted once)
- Response cells from all exported preflop voluntary decisions (Horses and people, pooled SEPARATELY):
  key = (pool, level L = raises so far 0/1/2/3+, facing_allin yes/no, players behind 0/1/2/3/4-5/6+,
  depth bucket <=10, 10-15, 15-25, 25-40, 40+ bb of the actor's effective stack).
  Outcome categories: fold, passive (check/call), raise (non-all-in), jam.
- Pool frequency of a cell = MEAN OF PER-PLAYER FREQUENCIES (every player weight 1). A cell is refused if one player
  holds > 30% of its observations or it has < 8 players; fallback order: drop players-behind -> coarse depth
  (<=25 / >25) -> drop depth. No level left = range_cell_refused.
- Opponent's own record replaces the pool only where the opponent has >= 10 observations in the same (fallback) cell
  and |own - pool| > 2 SE (SE = sqrt(p(1-p)/n_own), p = pool) on the aggressive frequency (raise+jam) or on fold.
- Ranges are linear bands over a fixed hand order (169 classes by preflop all-in equity vs a random hand, combos
  weighted, hero's card removal applied): an aggressive action = top a%; a passive continue = the next c% band.
  A player already in the hand keeps that range; their response to hero's raise is applied within it
  (re-raise = top (raise+jam) share of their range, call = next band). Sizing-blind: a non-all-in raise and a jam
  in the same cell share the aggressive band.

## 5. EV model (chips, relative to folding now; fold = 0)
- Equity: hero class vs opponent band from a precomputed 169x169 all-in equity table (phevaluator, Monte Carlo,
  >= 4,000 boards per pair), combos weighted with hero card removal.
- Call / limp: pot after call P; heads-up postflop EV = R(SPR, IP/OOP) x eq x P - call. If the call or the bet faced
  is all-in (or the remaining effective stack after calling is 0): R = 1 (showdown). Players behind who have not
  acted: each attacks with their cell's (raise+jam) frequency; if any attacks, hero continues only if calling off
  against the attacker's band beats folding (hero's call is lost otherwise); behind players' flat calls are ignored.
- Raise to S: each live opponent responds per their cell (level L+1). All fold -> hero wins pot. First continuer
  (in action order) is the only opponent: calls -> postflop with R at the new SPR (hero as aggressor), or re-raises
  -> treated as all-in at effective stack (hero then calls off or folds, best of the two).
- All-in: each opponent calls with their cell's continue frequency (top band); first caller only (2+ callers
  modelled as the first caller heads-up — a stated simplification); showdown, R = 1.
- Realisation R: ratio estimator R = sum(W)/sum(e) over Horse-vs-Horse two-way flops with both players' cards
  known, W = (end stack - stack at flop start) / flop pot, e = exact flop equity (all turn/river runouts), per
  (SPR bucket <1, 1-3, 3-6, 6-12, 12+) x (IP, OOP); fit on hands whose sha256(hand id) starts with 0-3 (excluded
  from judging), half-split for an out-of-sample check, SE by bootstrap over hands. Not a fixed constant.

## 6. Tournament value
- Malmuth-Harville (Plackett-Luce with weights = stacks) prize equity where payouts and the field's stacks are known:
  payout vector = `tournament_payouts.amount` sorted descending (satellites: equal seat values plus any cash
  remainder = satellite seat equity). Field = the table for SNG/Spin and for final tables (playersLeft = players at
  table); otherwise, for ICM-relevant MTT nodes, other tables' stacks from their latest hand before the decision
  (accepted if within 15% of playersLeft; missing players filled at the mean). Exact Harville by subset DP for
  n <= 11; Monte Carlo (exponential race, 20,000 draws, common random numbers across actions) above.
- Branch stacks: showdown branches are evaluated exactly (win/lose with the opponent's stack moving); a postflop
  (realised) branch is evaluated at its expected stack. EV$ is converted to bb by dividing by (prize pool / total
  chips in the field) and by the big blind.
- Not ICM-relevant (far from the money): chip EV.
- Bounties as of the decision: head(P,t) = tournaments.bounty_amount + sum(tournament_bounties.added_to_collector_bounty
  where collector = P and created_at < t). Winning an all-in that eliminates opponent j (hero covers j) adds:
  PKO 0.5 x head(j) cash + 0.5 x head(j) head increase valued at 50% of face; fixed bounty: bounty_amount.
  $ -> chips at (buy_in_amount - bounty_amount) / starting_chips per chip (cEV nodes) or added to $ equity (ICM).
  Mystery bounty before activation = regular; after activation UNJUDGED (values hidden).

## 7. Validation (numbers reported, no pass/fail bar)
- Second evaluator: on 300 random judged decisions, recompute every action's EV with treys Monte Carlo on hero's exact
  cards vs the exact opponent combos (no class table); report verdict agreement and mean |dEV|.
- ICM: exact Harville vs the Monte Carlo on every judged node with n <= 11 (or 300 sampled): mean |d$|.
- Realised chips: on judged nodes that went to a preflop all-in showdown, mean(realised chips - modelled EV of the
  recorded action) with SE and n; and the realisation model's out-of-sample predicted vs realised W.
- Every count is also split with/without people and by format.

## 8. Output
- `HVH-TRN2.nodes.jsonl`: one line per decision in the `--placed` format of server/scripts/audited-decision-replay.ts:
  {hand, seat, street:"preflop", k, recorded{action,amount}, verdict CORRECT|MISTAKE|UNJUDGED:<reason>,
  cls ok|bad|unjudged, better[kinds], finding (stratum), prices{tol, oneStreet{fold,call}, twoStreet{same}, raise
  [[raise-to bb, EV, EV]...] (all-in is the last point)}, plus info fields (stratum, tags, d_bb, format, ev_loss_bb)}.
  Amounts in bb. Both price models carry the same single EV (this model has one price).
- `HVH-TRN2.job.json` in the form scripts/hvh48-audit-nodes.py writes (hands with actions, horseHoleCards, nodes).
- Pack frozen: sha256 of both files recorded in LOG.md and README before the PR.
