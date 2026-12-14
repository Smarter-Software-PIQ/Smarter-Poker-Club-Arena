# The postflop rolled sites are priced, never drawn (horsePostflopIsPricedNeverRolled, ships dark)

Stage 2 of the owner's no-coin-flips ruling. New Horse option `horsePostflopIsPricedNeverRolled` (default OFF; nothing
changes until it is switched). With it on, postflop only: the rolled bluff sites are priced as stage 1 prices them;
the value-side rolls (lead, slowplay, dangered check, thin value, value raise) bet exactly when the bet is worth more
than the check on the measured continuing range of people (or a recorded fallback where no cell qualifies, the record
naming which); the main equity estimate is converged in a node-keyed stream; and the close EV mix is settled by the
converged value, a true tie going to the lower-variance action. It turns none of the three older determinism options
on. Preflop is stage 3 and is still owed. One grade on held-out hands of Dec 8 and Dec 9: see
docs/horse-option-authority.d/horsePostflopIsPricedNeverRolled.md for the verdict. Also a docs-only proposal that
determinism options be judged against a redraw control
(docs/proposals/2026-12-13-determinism-options-are-judged-against-a-redraw-control.md).
