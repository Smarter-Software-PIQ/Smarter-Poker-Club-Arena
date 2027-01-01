# Two flaky tests stop depending on when things land

Test code only. No migration, database function, engine or page changed.

## The cash cap proofs crossed an hour

`test-popular-games-get-the-tables-postgres.py` failed in CI at 11 PM Chicago with
"after: admissions admit that Main 1 at a full cap".

**Why it broke.** `fn_cash_hourly_table_range()` answers from the wall clock when its caller
names no instant. The proof read the cap once, seeded a floor to it, and asserted against it for
several seconds. At 22:00 the cap in that fixture is 40 and at 23:00 it is 29, so a run that
crossed 23:00 judged a 40 table floor against 29. The same proof also counted "today" in several
transactions, so a run over midnight counted two days.

**What changed.** `scripts/ci/cash_cap_fixed_hour.py` changes only the default instant of the
installed function, in the disposable database, to one midday Wednesday. The body and schedule
stay as the migrations wrote them, and it runs after the preimage digests are checked. Nine
proofs that had the same dependency use it: popular games, a new table holds its slot, cash
doors, a called name, a table keeps its last human, an owed Main, a Lightning pool fills its
fullest table, the single pass census and the hourly caps proof. The proof that the cash floor
follows live humans has to run at the present moment, so it now reads the rule and the old
schedule at one instant and judges each state by the hour it was read in. The daily count and
its two readings share one transaction, so they share one day.

**What keeps it fixed.** `tests/a-cash-cap-proof-runs-in-one-hour.law.test.ts` fails when a proof
under `scripts/ci/` reads the present cap without pinning the hour or installing a fixed range.

## The Cashier test clicked a row that had just stopped being pickable

`cashier-trade-launch-audit.test.tsx`, "returns to the cashier start after a confirmed send (or
ticket), with fresh keys for the next send", sometimes ended with "Unable to find role dialog and
name /Send Out/".

**Why it broke.** A confirmed send reads the roster again in the background, and rows cannot be
picked until their order is final (#14508). The list reports busy only once that read has landed.
The helper waited for "not busy", which was already true because the read had not landed yet, and
then awaited the row. When the read landed in between, the click hit a disabled checkbox and was
dropped, nobody was selected, and Send Out never opened. More time would not have helped.

**What changed.** `pickMember` finds the row, proves it can be picked, clicks it and proves it was
picked in one turn, with no await in between. The page is unchanged: it kept a pick made before
the read landed, and it refused a click on a row it showed as disabled.

**What keeps it fixed.** The test now also runs with the roster read held back until the next send
has started. Those two cases fail every time with the old helper and pass with the new one.

## Club Data refresh floor at midnight Pacific

`a-background-refresh-never-blanks-an-operator-page` failed in CI at 1:58 AM Chicago with "expected 3 to be less than or equal to 2". The page rolls its report to the new day at midnight Pacific, which is a correct extra read, and the test's two simulated minutes crossed it. The file already pinned midday, but `useRealTimers()` after the first test gave the wall clock back. The clock is now set before every test, and a case checks it. Starting the old test at 1:58:56, 1:58:58 or 1:59:57 AM Chicago fails it every time.
