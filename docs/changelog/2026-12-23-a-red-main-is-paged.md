# A Red Main Is Paged

Main broke a law at 7:10 AM Chicago (#14120) and nothing reported it until a person did, at 10:11.

**Why nothing reported it.**

- `ci.yml` has no push trigger. On main it runs when GitHub's schedule fires: 5:30 AM and 8:13 AM that day. The second run failed at 9:04 AM on the broken law, and no alert reads that run.
- "Laws on current main" checks pull requests. A law that is red on main itself is left out of their verdict, which is right, and was reported nowhere.
- `check-main-is-green` waits for six hours of red and rides an hourly schedule that ran at 4:10 AM and 11:22 AM.

**Fix.** `a-red-main-is-paged.yml`, on two events and no timer:

- A push to main runs, on main, the laws it can have broken: those changed since the last main found good, and those that name a changed file or a function a changed migration defines. A law counts when it fails twice there and passes on that last good main. While main is red the range grows, so the broken law runs until it passes. For the push that broke main it selects the broken law and 26 others of about 3,000.
- A scheduled `ci.yml` run on main that ends in failure.

Either fires `MainIsRed` in the production alerts, addressed to the fleet, once per episode, and the next good answer resolves it. `check-main-is-green` is unchanged and still reads every workflow, this one included.

**Not covered.** A law that names nothing the push changed, and tests that are not laws, wait for the next scheduled `ci.yml` run; its failure is now paged.

`tests/a-red-main-is-paged.law.test.ts` replays that morning.
