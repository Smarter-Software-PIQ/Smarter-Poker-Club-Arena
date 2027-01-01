# The Buy-In Check Waits Out The Engine Break

**Seen.** Post-Deploy E2E 53159410254 failed five buy-in checks between 10:01:09 and 10:01:53 AM Central on January 1, 2027: "Tournament row missing an expected register or alternative action".

**Cause.** The 10:00 AM engine cutover was in its break. Every Join button then counts down ("Opens In 2:41") because the database refuses entry. The shared helper knew nine other labels and read that one as a broken row. Eight cutovers a day make this certain for some sweep.

**Now.** The helper waits for the door to open, up to seven minutes, and then does its work. A hold that outlasts a cutover fails and says so. The case that proves it takes the label from the app's own `entryFreezeLabel`.

Players were not affected.
