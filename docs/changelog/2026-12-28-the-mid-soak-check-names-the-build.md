# The mid-soak check names the build it judges

At 08:24:01Z on December 28 the Backup stopped the soak of 146e885f01c9: "became unselectable mid-soak:
migrations_tree_diverged,migrations_installed_after_copy". Production had installed 20261226180208 and 20261228050303 at
about 08:17Z, after the copy. Each only registers a Horse option name, and the selector leaves such files out (O33).

The mid-soak check asks the same tool, but did not say which build it judged. The tool then counts every register-only
file ever written (547 installed), which is over its limit of 100, so it leaves out none. On that night's data the tool
from main answers "copy lacks 20261226180208, 20261228050303" without the build and "lacks nothing" with it.

`o1_copy_state` now passes `--sha "$SHA"`. Nothing else changes: an engine migration installed after the copy still stops
the soak, and an unreadable answer still keeps it and says so. Law:
tests/the-mid-soak-check-names-the-build-it-judges.law.test.ts: the function as the workflow writes it, against the real tool, with one existing assertion that now also asks for the name.
