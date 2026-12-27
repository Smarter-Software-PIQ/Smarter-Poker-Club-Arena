# Type Checks Fit The Memory

**What happened.** The Mac Studio restarted at 11:21 PM Chicago on December 25. macOS had logged four out-of-memory
emergencies from 11:07 to 11:13 PM. The last one shows fourteen `node` processes of 7 to 10 GB each, started within about
four minutes of each other, and one Python job of 28.5 GB, on a machine with 96 GB.

**Why.** One server type check may use 10 GB. The push queue counts processors: four heavy pushes and, since that
afternoon, seven light ones at once. It looks at memory only when it lets a job in, before the job has grown. A check run
by hand was in no queue at all. The reports name programs, not commands, so how many of the fourteen came from pushes and
how many were run by hand is not known; both now take the same line.

**What changed.** Every type check waits in a line as long as the machine's memory: four at once on the Mac Studio.
`scripts/dev/typecheck.sh` is the way to run one by hand. Nothing is skipped.

**Not changed.** The Python job is not limited by this.
