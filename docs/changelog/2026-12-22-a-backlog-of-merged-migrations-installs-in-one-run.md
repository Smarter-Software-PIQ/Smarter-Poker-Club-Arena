# A Backlog Of Merged Migrations Installs In One Run

**What broke.** `20261222061318` was refused at install at 10:16 UTC on December
22 (its probe outlasted the statement limit). Merged migrations install oldest
first, so by 16:22 UTC 18 more, from the promo, referral, cashier, Home Games and
other lanes, were refused behind it with nothing sent.

**Why fixing the head was not enough.** `install-older-merged-first.mjs` allowed
five older files a run. The run that installs a repaired head drains five more;
from then on every newer run counted more than five older files and refused with
nothing sent. The queue could only empty by dispatching the oldest file by hand,
several times.

**The fix, at that line.** A run sends the oldest pending files for as long as the
job has time: the first five always, then more while three minutes of that phase
remain. If the backlog still outlasts the run, the files it installed stay
installed, the target is not sent, and the next run goes on from there. Order,
one send per file, stopping at the first refusal, the nightly freeze and the
cutover holds are unchanged. The two phases together stay inside the job's 35
minutes (queue 15, one admission wait 12, two budgets of 3).

**Pinned by** `tests/an-older-merged-migration-installs-first.law.test.ts`: 18
files install whole, a slow backlog always makes progress and finishes, the
target never goes out over a missing older file, and the budgets fit the job.
