# The laptop felt check runs before merge

- The high-DPI table test failed in production on December 24 (run 51561183494): it expected a "rules" line on the felt watermark to be hidden at 1366x768 and 1536x864, and it was not.
- **Cause:** #14186 wrote the hide rule inside the `max-width: 768px` split-screen block, so no laptop ever read it. The line itself has not been drawn since #7609 on October 21, so no player saw it. The law only checked that the text was in the file, and the browser test ran only after publishing.
- **Fix:** the unused CSS is deleted. The test now draws caption lines the table really uses and measures that the watermark clears both plates.
- **Hardening:** the test needs no live site, so it now also runs in CSS Beat before merge. The law fails if the rules line comes back.
