# The option guard's bootstrap reads each call's own list (no more IndexError on a long window)

2026-12-11, PLO lane worker mismatch19 for lead-19 (lane folder plo-lead16-01BNteGa/mismatch19).

`scripts/ops/horse-option-guard-replay.py value` crashed with `IndexError: list index out of range` in `boot_total`
when valuing Nov 20 - Dec 3 (the guard's daily read could hit it on any window). Cause: an estimated call is priced
against the bettor's shown bets in its cell, minus the call's own hand. Two calls under the same mix key can therefore
hold lists of different lengths. `boot_total` took the first call's length as the size of the key's mix and drew
indices from it, so a later call with a shorter list read past its end.

Fix at the source: each estimated call now carries the ids of its mix entries (`Xh`, hand id and occurrence). The mix
of a key is the union of those ids; each bootstrap round draws once per mix and every call reads only the drawn entries
it holds (a call holding none of them keeps its own mean for that round). Calls without ids (the legacy tripwire
method) keep the old behaviour, grouped by key and length. The point totals are unchanged; only the SE path changed.

Proof: the selftest (`python3 scripts/ops/horse-option-guard-replay.py selftest`, run by the person-exploit-alarm
workflow) adds two calls under one key whose lists differ by their own hands; it fails on main with the IndexError and
passes here. The Dec 4-8 window values byte-identically before and after; the Nov 20 - Dec 3 window that crashed now
completes.
