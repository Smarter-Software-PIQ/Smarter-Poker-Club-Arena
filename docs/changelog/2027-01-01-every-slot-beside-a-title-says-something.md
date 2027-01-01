# Every slot beside a title says something, and no fairness verdict is green

**What a player saw.** On Diamond Spins the painted head of "Check Any Spin",
"Recent Wins" and "Replay Summary" carried an empty plate on its right side. It
looked like a button that had lost its words. The verdict of a fairness check was
printed in green.

**Cause.** The painted head is one picture with a slot for one word cut into it.
The word is the `pill` of `SpadeConsoleHead` and nothing requires it, so a
caller that left it out drew the slot and put nothing in it. These callers left
it out. Plinko's fairness panel already filled it.

**Now.**

- Check Any Spin says Sealing, Sealed, Checking, Verified or Mismatch, whichever
  is true. Mismatch is red, the others blue.
- Recent Wins says Latest, Biggest Wins says Top 5, the saved spins say Saved and
  the bonus replays say Replays.
- The verdict is blue on Spins, Crash and the wheel card.

**Held by** `tests/e2e/css/diamond-spins-fairness-slot.spec.ts`. It opens the page
on a phone and a desktop, reads the word in each slot, checks a real receipt and
reads the painted colour of the verdict. On the page before this change it fails.
