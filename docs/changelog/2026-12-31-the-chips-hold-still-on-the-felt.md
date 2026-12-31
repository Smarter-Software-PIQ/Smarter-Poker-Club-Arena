# The chips hold still on the felt

Written December 18 as #13679, which never merged. Rebuilt on December 31's main, where the old stylesheets still move a bet between 24 positions in 40 painted frames.

Dan, 2026-12-18, with a 95 second recording from his iPhone (Midnight Free Buy,
Table 17, 1:33 AM Chicago): "THE CHIPS MOVE BACK AND FORTH WHEN THEY ARE PUT IN
THE POT, INSTEAD OF BEING 100% AND ALWAYS FIXED, AND SOMETIMES THEY EVEN SUPER
GLITCH WHERE THEY MOVE BACK AND FORTH REALL FAST."

Three defects were on the recording. Each was reproduced, fixed at its cause and
pinned.

## 1. Every bet flipped between two places

**Seen.** Trey's bet stepped about 8px sideways and back. Talia69's all-in jumped
between the pot and her seat. Bursts of about two seconds at full speed, then
once a second, for as long as the bet was on the felt.

**Cause.** With Reduce Motion on, a universal CSS rule set
`transition-duration: 1ms` on every element. `transition-property` defaults to
`all`, so that is not "almost no motion": it is a transition on every property
of every element. `useProtectedCardLayout` writes a bet's offset and measures it
in the same pass. Mid-transition the measurement is still the old spot, so each
pass reached the opposite answer to the one before, and the `transitionend` it
caused asked for the next pass.

**Why it looked worse some of the time.** `layoutPassBudget.ts` (2026-12-17)
lets a self-feeding loop run 90 passes, then holds it to one a second, and any
outside event restarts the 90. It slowed the loop and left it running.

**Why nothing caught it.** The browser layout tests ran with motion on, where
the rule does not apply. The unit test for the rule asserted the 1ms.

**How old it is.** The value before 2026-12-12 (0.01ms) fails the same test, so
no change that week started it.

**Fix.** A universal transition duration is now `0s`, which never starts a
transition. The rule had been copied into fifteen stylesheets, and the one in
`TablePage.css` out-ranks the global file, so all fifteen changed. Animations
keep 1ms: they have a final frame to land on, a transition does not. Bets also
declare `transition: none` themselves.

## 2. The pot in the middle dropped and bounced

**Seen.** On the all-in: 1,821, the chips in the middle vanish, 238, back up to 1,821. On the river: 865, 1,271, 865, 1,821.

**Cause.** The pill showed the engine snapshot's pot less the bets on the felt.
The action event raises the felt before the snapshot that contains the bet, so
the bet was taken off a pot that did not hold it. On a new street the order is
the other way round. This happened to every player, whatever their motion
setting.

**Fix.** `potStreetBets` is written wherever `pot` is, from the same snapshot,
and `useCollectedPot` lets the figure rise only when the chips have swept in.

## 3. A bet's amount stayed behind

**Seen.** "478" printed alone on the felt for 0.7s after its chips had gone.

**Fix.** The amount leaves with its chips.

## Held by

- `tests/e2e/css/the-chips-hold-still-on-the-felt.spec.ts`: the recorded hand on
  the real seats, layout and styles, read as each frame is drawn. A bet at
  rest holds one position and a new bet settles at most once. Chromium and WebKit, Reduce Motion on and off. The old stylesheets
  record 40 moves in 40 frames.
- `tests/the-chips-hold-still-on-the-felt.law.test.tsx`: no universal transition
  in any stylesheet, the pot and its bets written together, and the recorded
  pot sequences.

## Known and unchanged

The blinds of a new hand settle once, by about 30px, while the cards are being
dealt. The layout reserves their final spot when the deal has landed.

A machine too slow for a layout pass per event places a landing bet once more
when it has landed (`layoutPassBudget.ts`, December 22). The browser proof allows
that one settle and nothing more.

## A small table fix that travels with it

- From #13754: a tournament chip leader's stack no longer pulses as critical when
  the top 10 percent hold under 10 big blinds, and stacks in the dark hand replay
  are white like the live table. That change's cutoff fields were not carried:
  neither the engine nor the summary read sends one.
