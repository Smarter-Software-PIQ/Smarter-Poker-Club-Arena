# Proposal: judge a determinism option against a redraw control (not adopted; docs only)

Status: PROPOSAL, 2026-12-13, PLO / Horse strategy lane (lead-20, worker nocoin20). It changes no law, no scorer and
no test. `server/src/engine/EveryHorseOptionRecordsItsReplay.law.test.ts` stands exactly as written: an authority file
may claim "Evidence MET" only when no replay row has newlyWrong above fixed. This note asks the owners of that law to
consider one addition for one family of options, and records the measurement behind the request.

## The problem

The audited replay (`server/scripts/audited-decision-replay.ts`) scores an option by replaying audited real decisions
with the option off and on and counting the changed decisions the audit judged: fixed (the audited mistake is no
longer made) and newly wrong (a decision the audit accepted is now different). For an option that adds a rule this
is the right question. For an option whose whole purpose is to END A RANDOM DRAW it is not, because of how the "off"
side is built: the off arm is the action most common over three seeds (1, 7, 42) of a decision that today is drawn at
random. The audit judged the action that was actually drawn live. At a node where today's engine mixes, any
replacement of the draw, including one more draw of the very same engine, lands on a different action a large share of
the time, and each of those is counted "changed"; where the audit had accepted the live action it is counted "newly
wrong". The score then measures how often the old engine disagreed with itself, not whether the new decision is worse.

## The measurement (lane folder `plo-lead16-01BNteGa/nocoin19/redraw/`, 2026-12-11)

The control: the option-OFF engine, replayed on each audited set with ONE fresh seed, scored by the repo scorer
against the same off baseline (seeds 1, 7, 42) as if it were an option. Twelve fresh seeds (1001 to 1012) per set.
Nothing but the seed differs between the two sides.

| audited set        | audited decisions | control: fixed minus newly wrong, mean of 12 | SD  |
| ------------------ | ----------------- | -------------------------------------------- | --- |
| HVH48-A (PLO)      | 3,280             | -30.8                                        | 6.3 |
| HVH48-B (PLO)      | 3,884             | -43.4                                        | 6.2 |
| HVH48-D (NLH cash) | 3,891             | -34.2                                        | 4.0 |

So an engine that is identical to production, redrawn once, "fails" the fixed >= newly wrong bar by 31 to 43 decisions
on every set. Stage 1 of the no-coin-flips work (`horseBluffIsPricedNeverRolled`, #13224) scored -35, -40 and -28 on
the same sets: within 0.7, 0.5 and 1.6 SD of the control, that is, indistinguishable from a redraw. The three older
determinism options fail the same way for the same reason (the diagnosis is in the lane log `nocoin19/LOG.md`,
6:40 PM entry: in 44 of 73, 51 of 67 and 40 of 57 of their newly wrong decisions the off seeds themselves disagree).

## The proposal

For an option declared as a determinism option (it replaces a draw with one answer), the audited bar is two parts:

1. Against the redraw control: per audited set, fixed minus newly wrong is at least the control's mean plus 2 SD
   (the control is rerun on the engine and the switch rows of the grade; at least 12 fresh seeds).
2. On nodes whose off action does not vary with the seed (one action kind over the base seeds and every control
   seed), the bar is the law's own: fixed >= newly wrong. Where today's engine does not flip, a change is the
   option's own doing and is judged as any other option's.

The raw scorer row is still recorded unchanged in the authority file, and an option that fails the raw bar still may
not claim "Evidence MET" under today's law; adopting the proposal is the law owners' decision, in its own change.

## What this does not claim

- It does not say the audited verdicts are wrong, and it does not ask for any verdict to be re-read.
- It does not excuse a determinism option that makes a decision worse where the engine did not flip: part 2 keeps
  the law's bar there.
- The control numbers above were measured on the engine and switch rows of 2026-12-11; a grade made later should
  rerun the control on its own engine rather than reuse them.
