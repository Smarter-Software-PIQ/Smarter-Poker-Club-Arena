# A deep Omaha table is not "outside the brain": the alert that fired 41 times in a week for nothing

**What was wrong.** The alert `HorseBrainOutsideDomainSurge` fired 41 times in the seven days to
2026-12-27 (and 91 times since October) with nothing wrong at any table. It counts Omaha
decisions that the Omaha "pack" refused as outside its domain. Since cash stacks deepened on
2026-10-25, 12-45% of PLO4 and PLO6 cash decisions a day are refused for one reason: the Horse
and the deepest opponent still in the hand both have more than 250 big blinds
(`depth_or_ante_outside_pack`, 99.7% of the count on Dec 21-27). The threshold of 40% was set
on days when that share was 2-5%.

**Why it is not a fault.** The refusal is a label. A pack can only change a decision at a table
dealt exactly two seats (the heads-up button open and the heads-up position bet); at any fuller
table it hands back the brain's own decision whether it refused the depth or not. So a deep
six-seat table plays exactly the same brain as a shallow one.

**Why the first fix missed.** #14226 (2026-12-24) excluded the case only when the receipt's mode
was `shadow`. A cash table runs the packs in `candidate` mode, so the clause matched no
production decision and the share did not move (33.6% on Dec 24, 36.9% on Dec 27). Its test
typed a `shadow` receipt by hand, so it passed.

**What changed.** The live counter (`poker_horse_policy_decisions_total`,
`HorsePolicyLedgerObserver.classifyHorsePolicyDecision`) now counts a depth refusal at a table
dealt MORE than two seats as `reference`, in every mode. A two-seat table, and a state that does
not say how many seats were dealt, keep counting as `outside_domain`, because that is the one
place the refusal withholds something. The alert's text no longer says the Horse "fell back":
it is the same brain. The runbook says what the count leaves out.

**No Horse decision changes.** The counter runs on the main thread after the decision has been
validated and its execution record made; nothing reads what it returns. The packs, the brain
and every switch are untouched.

**Expected effect.** In the decision records of Dec 23-27, cash Omaha decisions with no pack
label at a two-seat table were 0 to 97 a day out of 110,000 to 123,000 PLO4 decisions (under
0.1%), and 0 to 25 a day for PLO6. With the seat-count refusals that remain counted (1,028 PLO4
decisions on Dec 24, nine-seat tournament tables), the counted share for Dec 21-27 falls from
36.0% (PLO4) and 34.1% (PLO6) to under 0.2%. The alert then fires on a real move: nine-seat
PLO4 tables, a new variant, or heads-up deep play growing. The daily table
`horse_brain_telemetry` still holds the pack's raw answer and will keep reading 30-40%.

**The guard.** `server/src/engine/horseDecision/aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts`
builds every case through the real brain in the mode the admission functions give a production
cash table, so a clause that cannot match that mode fails it; it also fails if a pack ever
gains a deviation at more than two seats, which is the premise of the rule.
