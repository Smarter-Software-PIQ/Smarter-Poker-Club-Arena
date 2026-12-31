# The multiway opening price scores a hand once

On December 31 the engine qualification of `49983286a` (02:38Z) and `5284ef667` (09:25Z) failed on one test: the
staged-option cost law, `holdemMultiwayOpeningValueBetIsPriced`, at 2.01 and 2.02 against a limit of 2. A build that
fails qualification cannot be released.

**Cause.** The option was close to the limit on every run: eight passing qualifications that day read 1.64 to 1.82. Its
price compares the Horse's hand with every opponent's range on up to 46 river cards. The ranges are read on the same
board, so the same two cards sit in several of them, and each was scored again for every opponent.

**Fix.** Each distinct hand is scored once per river card and the opponents share the answer. The limit is unchanged.
On one machine the tail went from 1.63 to 1.44 and 1.52. 600 random fields gave identical answers before and after.

The option is OFF in source and its authority file records no gain. No Horse decision changes.
