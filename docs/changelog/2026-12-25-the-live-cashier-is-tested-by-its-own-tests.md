# The live cashier is tested by its own tests (2026-12-25)

After every publish the cashier proof starts from main, which is often already ahead of the client that just went live.
A Cashier change in between made it refuse ("the served component differs from the verifier source"), so it was red with
nothing wrong and the live page went unchecked. It now takes `src` and `tests/e2e` from the served commit, once that
commit is proved to be on protected main. The verifier, the account tool and the database contract still come from the
commit that was admitted.
