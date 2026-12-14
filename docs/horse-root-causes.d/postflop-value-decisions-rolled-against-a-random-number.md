---
group: Zero Bluffs And Random Bluffs In PLO
options: [horsePostflopIsPricedNeverRolled]
guards: [aHorsePostflopIsPricedNeverRolled.law.test.ts]
---

### horsePostflopIsPricedNeverRolled

- Symptom: with every determinism option off (production), about 1,829 Horse decisions a day with a person live at the node changed their action with the random draw (Dec 10, 20 seeds; lane census nocoin19/CENSUS.md). After the bluff tables, the largest postflop sources were the VALUE rolls (V7 thin value 210 a day, V8 value raise 87, V2 slowplay 69, V1 lead 38, V4 dangered check 28), the V38 indifference mix (174) and a single unconverged equity sample deciding close spots.
- Why and how: these sites were written as frequencies (thinFreq, slowplayFreq, a raise frequency from the style's aggression) rolled against a random number, and the V38 engine mixed between actions inside a window of the best EV. None priced the bet against the check on the hands that actually continue. The three older determinism options removed the draw by freezing one sample or one fixed side, which the audited replay scored as newly wrong decisions.
- Fix: horsePostflopIsPricedNeverRolled (default OFF; turns none of the three older options on; postflop only): the bluff sites use stage 1's price; each value site bets exactly when F P + (1 - F)(eqCalled (P + 2A - C) - A) beats the check or call, eqCalled from the measured people continuing range where a cell qualifies (each person once, at least 4 people and 10 hands, nobody above 30%), else the recorded (1 + eq) / 2 fallback, the receipt naming the source; the main equity is converged (3x, node-keyed); the V38 pick is the higher EV beyond 2 SE of the gap, else the lower-variance action.
- Guard: aHorsePostflopIsPricedNeverRolled.law.test.ts, aHorsePostflopIsPricedNeverRolledIsFast.law.test.ts.
- Gap (open): preflop is untouched (stage 3 of the ruling, still owed: PLO preflop size and pressure draws, the NLH tournament preflop frame); the facing-bet semi-bluff raise tables and the V53 pressure raise still roll postflop; the measured continuing ranges cover hold'em heads-up only (Omaha reads the engine's existing PLO value prices, multiway uses the fallback).
