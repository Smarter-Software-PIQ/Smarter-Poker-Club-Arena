# No verdict is not a refusal

**What happened.** At 11:41 AM Central on December 26 a critical alert (464172, with a "0 chips drift" copy as 464173 and 464174)
said Backup certification had REFUSED candidate `a83d36ae0217`. Nothing was refused. Backup Engine run 51983736116 spent its
three-minute planning limit waiting for a code download that never finished, so it never reached the Backup host. The status
it wrote was `error`: "reached no verdict ... tested nothing". Two other candidates were certified for the 1:00 PM cutover.

**Why.** `scripts/ci/backup-refusal-notice.mjs` read `failure` (the build was judged and refused) and `error` (nothing was
judged) as the same thing.

**Fix.** A refusal is always raised. A run with no verdict is raised only when no candidate was certified within the last three
hours, which is one engine cycle, because only then is the next cutover at risk. Otherwise the workflow prints it as
`unsettled`. A certificate whose time cannot be read does not count as fresh. Three cases in the law pin this.
