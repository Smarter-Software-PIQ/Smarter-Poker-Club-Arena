# 2027-01-01: the Club Data test keeps one day

**Seen.** Client publication 53109712863 failed six cases of `club-data-simple-page.test.tsx` at 08:00:06Z (found with alert 467097).

**Cause.** The file works out today's Pacific date once, when it loads. That run crossed midnight Pacific, so the page opened on January 1 while the test still expected December 31. The page was right.

**Fix.** The file runs at noon Pacific of the current day. Cases that set their own date still do.

**Checked.** With the clock started two seconds before midnight Pacific and left running, seven cases failed before and none fail now.
