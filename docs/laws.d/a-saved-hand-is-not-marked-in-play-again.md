# tests/a-saved-hand-is-not-marked-in-play-again.law.test.ts

`smarter_private.f06_hand_dispatch_guard` returns before it touches `f06_hand_dispatch` when the hand already has its row in `hand_atomic_commits`, so a second copy of a saved hand never deadlocks with that hand's own post-commit work; a hand that is not saved yet is still marked with its own transaction, and a fenced permit or a hand without a permit is still refused.
