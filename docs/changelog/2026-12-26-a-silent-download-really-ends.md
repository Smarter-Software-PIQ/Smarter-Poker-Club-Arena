# The guard against a silent download now ends one

**Seen.** Four required checks hung for their whole ten minutes on the code
download between 8:31 PM on December 25 and 2:13 AM on December 26, with the guard
of December 25 switched on. Each needed a person to rerun it.

**Why.** The guard told git to give up below 1 byte a second for two minutes. A
git server that is still preparing its answer sends a 5-byte "still here" packet
every five seconds: exactly 1 byte a second. Measured with real git against such a
server and the production values: the old floor held on for 362 seconds and ended
only by a rounding accident; the new one ends at 122.

**Fix.** The floor is 1,024 bytes a second in all eight workflows that decide a
merge. A normal download moves over 100 MB a second. actions/checkout then asks
again, twice.

**Stays fixed.** `a-required-check-never-waits-on-a-silent-download.law` now runs
real git with the workflows' own floor against a server that only says "still
here", and shows that the old floor hangs. The first law only read the setting,
which is how a setting that did nothing passed.
