# The guard against a silent download now ends one

**Seen.** Four required checks hung for their whole ten minutes on the code
download between 8:31 PM on December 25 and 2:13 AM on December 26, with the guard
of December 25 switched on. Each needed a person to rerun it.

**Why.** The guard told git to give up below 1 byte a second for two minutes. A
git server that is still preparing its answer sends a 5-byte "still here" packet
every five seconds: exactly 1 byte a second. Measured with real git against such a
server and the production values: the old floor held on for 362 seconds and ended
only by a rounding accident; the new one ends at 122.

**That was half of it.** The World Hub pull request that set the same new floor hung
for five minutes on its own first run. git applies the floor to a transfer; while
it is still connecting there is none. Reproduced: a server that accepts the
connection and never answers holds git past every limit it was given.

**Fix.** Both, in all eight workflows that decide a merge. The floor is 1,024 bytes
a second. And the checkout step has three minutes, after which the next step asks
again with a fresh connection, as the publisher has done since December 25. Of
1,998 good checkouts measured, the slowest but one took 111 seconds. Twelve short
jobs gained eight minutes of limit so that both tries fit; their work is unchanged.

**Stays fixed.** `a-required-check-never-waits-on-a-silent-download.law` runs real git
against both kinds of silent server, and refuses a checkout without its second try.
The tests that pin `ci.yml` read it through `tests/support/checkoutTwice.ts`, which
proves each pair is exactly one checkout asked for twice before it folds it away.
