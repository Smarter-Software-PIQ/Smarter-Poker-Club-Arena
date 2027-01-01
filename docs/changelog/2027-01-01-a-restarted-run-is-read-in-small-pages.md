# A Restarted Run Is Read In Small Pages

**Seen.** `scripts/ops/random-test-failures.mjs` answered "GitHub did not answer (HTTP 502)" every time it was asked on January 1, 2027.

**Cause.** It asks for the jobs of each attempt of a restarted run, a hundred at a time. For 4 of that day's 14 restarted runs GitHub answers that question with a 502 every time; thirty at a time always works. One such run lost the whole list. The hourly watch that opens a `TestFailsByChance` row asks the same question, so it could not read those runs either.

**Now.** Both read thirty jobs a page until a page is short.

**What the list says.** In 24 hours, 14 of 636 pull request runs were started again. Twelve jobs failed first and passed later, one test twice and the rest once each.
