# holdemTournamentBlindDefenceIsRobustlyPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261210115731_horse_option_register_holdem_tournament_blind_defence_robust`. **Evidence NOT MET** for switch-on: its replay on the audited Hold'em tournament decisions (HVH48-E, committed scorer `server/scripts/audited-decision-replay.ts`, 2026-12-10) fixed 3 and made 11 newly wrong, so the replay law does not let this file claim MET (see Replay). Its one pre-registered lane grade on 43,879 recorded decisions passed every chip bar, flag-off and speed (see Evidence). This file does not switch anything on.

Built 2026-12-10 by PLO lead-17 worker nlh-bd2 (branch `agent/plo-lead17/nlh-bd2`, build commit `a2db056ed7eb`), the successor of `holdemTournamentBlindDefenceIsPriced` (whose code is unchanged and stays its record; with it on, it owns the node).

## The Disagreement It Answers

`holdemTournamentBlindDefenceIsPriced` met every lane chip bar (+0.380 +/- 0.050 bb per changed decision at 70% realisation, n 2,281) but its HVH48-E replay was 7 fixed / 59 newly wrong. Settled node by node (lane record `plo-lead16-01BNteGa/nlh-bd2/DISAGREEMENT.md`, sha256 `34f06d25...`, written before any build): both hands known on all 66 scored nodes; the raiser's range measured on 15,183 later has_human NLH tournament hands with each player counted once; EV at the solved model's realisation and at the audit's fixed 0.72.

- Fold/continue flips facing a non-all-in open (33 newly wrong, 3 fixed): worth -0.07 +/- 0.08 bb at the solved realisation, -0.16 +/- 0.08 at 0.72, +0.26 +/- 0.48 on real hands. The audit is right on the sign; 19 of the 33 were a random draw from the equilibrium mix, the rest the equilibrium's pure action, none by a margin over the decision replaced. The 3 fixed (short committed calls) are real gains.
- Switches between two continuing actions (19): raise -> jam (9) loses (-0.63 +/- 0.40 measured, -1.48 +/- 1.01 real hands): the audit is right. Call -> jam in the big blind (7) gains (+0.51 +/- 0.28 measured, +2.00 +/- 0.72 real hands): the audit never priced the jam.
- Calls of a re-jam (7 newly wrong, 4 fixed): not the blind-defence price but the solved re-jam range the trio switches on. The audit's 4 "fixed" calls lose (-1.90 +/- 0.65 on real hands).

## What It Does

Same node as BlindDefence: three or more dealt, the Horse a blind facing the first, non-all-in raise, nobody else in, effective <= 25 big blinds, preflop, not All-In-Or-Fold (`HorseHoldemTournamentRaiseDefenceWiring.robustAnswer`, `HorseHoldemTournamentBlindDefenceRobust.ts`).

- Fold, call and all in are priced (big blinds, relative to folding) under three models already in the code: the anchored moved opponent at the solved realisation with the live bubble factor; the solution's own opponent; the v1 price on the measured open-width and fold-to-jam priors (its stated realisation, squeeze and overcall of the players behind).
- The decision the engine makes with the option off is replaced only by the action whose least gain over the three models is largest and at least 0.10 big blinds (`ROBUST_MARGIN_BB`). No random draw. A non-all-in raise (not priced against the measured opponent) is never replaced.
- Kept: nothing is pending, nothing attributed, the decision is exactly the option-off one. A change is owned against later layers as BlindDefence's answer is.
- The all-in call price is the option-off one (no solved re-jam range): `holdemTournamentRejamCallReadsPrecomputedRange` is inert beside it.

## Prior anchor

- Baseline: the no-record prior is the solved chip-EV equilibrium of the spot (`HorseHoldemTournamentRaiseDefenceSolved.data.ts`, the CFR+ table BlindDefence reads): model m2 is the solution's own opponent with no population or record input, and the option replaces the option-off decision only by an action that beats it by at least `ROBUST_MARGIN_BB` under every model, m2 included, so no population or record read can by itself move a decision away from what the equilibrium opponent supports.
- Population weight: m1 is BlindDefence's anchored opponent (`HorseHoldemTournamentRaiseDefenceAnchored.ts`): the measured population fold to the Horse's jam moves the equilibrium prior with trust min(0.25, n / (n + 4000)), halved when the population folds more than Nash (the exploitable side of the baseline). m3 reads the measured open-width and fold-to-jam priors (`HorseHoldemTournamentRaiseDefencePriors.data.ts`) but only as a veto: a change must also win under m1 and m2, so the population weight is never larger than in m1.
- Own record: in m1 the opponent's own record (fold to a 3-bet, first-in raise share, 3-bet share) moves his fold and raise width with weight n / (n + 20) decayed opportunities; in m3 his width and fold are scaled by his own first-in raise and fold-to-3-bet shares over the population's where his record is credibly outside it (`HorseOpponentExploit` read engaged), so a real sample dominates the population and the table.
- No unshown cards: no unshown hole card was read to fit any table; the population priors read shown actions and amounts only, equities come from the fixed 169 x 169 class table and the deciding Horse's own cards, and the flop realisation table was refit from engine self-play (law `ARaiseDefenceFitReadsNoUnshownHoleCard.law.test.ts`).

## Evidence (one build, bars hashed before any replay of the option)

Lane record `plo-lead16-01BNteGa/nlh-bd2/`: `BARS.md` (sha256 `224103aa30ff48e9...`), `LOG.md`, `GRADE.md`, `ejob/runs/gradeR/`, `lane/runs/gradeL-a2db056ed7/summary.json`, `lane/runs/speed-summary.json`. Arms: rj = `holdemTournamentRejamCallReadsPrecomputedRange` on (both arms); rb = rj + this option.

| bar                                                      | result                                                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| R1 repo law, HVH48-E (rb vs rj; rb vs off identical)     | fixed 3 / newly wrong 11 / changed 119: FAIL                                                                            |
| R2 rj vs off on HVH48-E                                  | 0 changed (inert)                                                                                                       |
| B1 safety                                                | 0 errors, 0 postflop changes PASS                                                                                       |
| B2 big blind fold share facing one open                  | <= 12bb 82.9% -> 19.2% (n 925); 12-22bb 73.8% -> 40.9% (n 1,101) PASS                                                   |
| B3 chips R = 0.7                                         | +0.659 +/- 0.052 bb (n 1,516; R = 1.0 +1.152 +/- 0.051) PASS                                                            |
| B4 fixed / newly wrong (1bb)                             | 409 / 84 PASS                                                                                                           |
| B5 people                                                | n 86, 16 people, top 18.6%: +0.436 +/- 0.286; without top +0.416 +/- 0.325; a person always calls +0.019 +/- 0.331 PASS |
| B6 jams                                                  | +1.712 +/- 0.192 (n 378) PASS                                                                                           |
| B7 formats                                               | bounty +0.625 +/- 0.062 (n 1,054), mtt +0.734 +/- 0.095 (n 453) PASS (spin n 9, thin)                                   |
| B8 cost (reported)                                       | decide time on/off median 0.924, p99 1.635                                                                              |
| F1 flag-off                                              | off arm of the graded tree = off arm of its parent on all 43,879 nodes: 0 differences PASS                              |
| F2                                                       | rj vs off on 43,879: 0 differences PASS                                                                                 |
| S speed (300 priced nodes, 5 timings each after warm-up) | rb/rj median 1.350, p99 1.863; rb per decision median 0.39 ms, max 1.87 ms PASS                                         |

The 11 newly wrong, priced as in DISAGREEMENT.md: 6 fold -> call (4 of them in the small blind; the call is positive at the solved realisation and negative at the audit's 0.72, e.g. +0.37 vs -0.16 bb), 3 fold -> all in (2 against a person: +0.90 / +1.46 measured, +5.6 / +7.4 on real hands; the audit priced only fold and call), 2 call -> all in (the audit did not price the jam). On these 11, the measured-range EV at the solved realisation is +0.40 +/- 0.18 (n 9 flips) and the real-hand EV +1.95 +/- 1.14; the scorer is verdict-only (a departure from an action the audit priced at zero loss counts as newly wrong whatever it is worth). That is the record, not an exemption: no law lets this file claim MET.

What is proven: the option removes 48 of BlindDefence's 59 newly wrong on HVH48-E and every side effect on the all-in call price, keeps BlindDefence's 3 real fixes, and passes every lane chip bar with a larger effect per change (+0.659 vs +0.380). What is not proven: that its small-blind calls are right under the realisation the audit assumes (they turn on the realisation model: positive at the solved self-play realisation, negative at 0.72), and prize pressure in chips (chip EV only, as every lane grade of this node).

## Replay

- Replay: fixed 3; newlyWrong 11; changed 119; unchanged 5037; unjudged 105; set HVH48-E Hold'em tournaments vs people 48h (AsOf memory, bounty as-of); scorer d0e456c4e43; source placed verdict-only; arm rb vs rj; replayed 5156 of 10937

Unedited scorer line (rb vs rj): `placed (verdict-only; 10937 audited decisions, 244 judged bad; joined by node: 5156 replayed, 5781 not replayed, base reproduces the recorded action on 4426): arm rb changed 119 (119 more aggressive, 0 more passive), resized 0, illegal 0, refused 0, errors 0; fixed 3, newly wrong 11, still wrong 0, ok to ok 0, unjudged 105; judged bad left unchanged 87; no bb (the audit declares no EV model); per receipt: holdem_tournament_blind_defence_robust_all_in 38 changed / 0 fixed / 5 newly wrong; holdem_tournament_blind_defence_robust_call 81 changed / 3 fixed / 6 newly wrong; holdem_tournament_blind_defence_robust_kept_seen 5 changed / 0 fixed / 0 newly wrong; holdem_tournament_blind_defence_robust_priced_seen 119 changed / 3 fixed / 11 newly wrong; holdem_tournament_raise_defence_blanket_stood_aside_seen 119 changed / 3 fixed / 11 newly wrong.`

Run 2026-12-10 ~06:00 Chicago: graded tree `a2db056ed7eb` (PR #13085 head + origin/main c7967faa4c4 + PR #13084's branch + this option), HVH48-E rebuilt read-only (job sha256 2207002838786f9c..., nodes sha256 2c3c1b16567c66b5..., both identical to the nlh-evidence run), harness `server/scripts/audited-node-option-replay.ts`, switch rows 2026-12-10 ~10:55Z, opponent memory as of each decision, bounty figures as of each decision (200 bounty-event nodes refused, not scored), seeds 1, 7, 42. The first scorer call for rb vs rj was refused (the off arm is identical to rj on all 5,156 rows: `--allow-unchanged off` was needed, the bars named rb); the same replay file was scored again with that flag; rb vs off, scored in the first pass, gives the same row.

After the grade, commit `26d31fbc2e` added the per-hand rule receipt of a replaced decision in `HorseLogic.ts` (receipt only); the HVH48-E replay re-run on it gives the same action and amount as the graded run in every arm on all 5,156 nodes (0 differences). The repository's flag-off check (`scripts/ops/horse-flag-off-check.sh`, quick set, graded tree against its parent) found 0 differences on 7,136 decisions.

- Graded-Code: sha256 effc7b6e84b2ee0e0e48f84a963e42f2e1c77808a7ec80ab59fa759d55072117; files server/src/engine/HorseHoldemTournamentBlindDefenceRobust.ts, server/src/engine/HorseHoldemTournamentRaiseDefenceWiring.ts, server/src/engine/HorseHoldemTournamentRaiseDefenceAnchored.ts, server/src/engine/HorseHoldemTournamentRaiseDefence.ts; graded 2026-12-10 on a2db056ed7eb

## Tests

`server/src/engine/aHoldemTournamentBlindDefenceIsRobustlyPriced.law.test.ts`: the rule (keeps below the margin, maximin choice, never replaces an unpriced reference), registration, off is off and a kept decision is the option-off decision exactly, every change beats the option-off decision by the margin under every model, no random draw, a non-all-in raise is never replaced, the all-in call price is untouched with the re-jam successor on, BlindDefence on owns the node, cost.
