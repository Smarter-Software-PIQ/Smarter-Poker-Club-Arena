# One Reader Of A Run's Jobs

**Broken.** GitHub answered 502 to `jobs?per_page=100` for some CI runs that had been started again. #15749 mended two readers and #15769 a third, each with a loop of its own. Six more read CI runs the same way: the comparison of open pull requests (one such run ended the whole check with "could not tell"), the check of main, three reads of the hourly watch, and the three that measure test times.

**Why.** GitHub gives up after about ten seconds. Measured on run 53124752104 (73 jobs, second attempt): a hundred jobs a page took 8.5 to 9.7 seconds and was refused once in four tries; fifty took 6.4. Nothing was wrong with the run, and asking again only waited again. The fault was seen in one script and repaired there, because there was no one place to repair.

**Now.** `scripts/ci/lib/run-jobs.mjs` reads every job of a run, thirty at a time. It also checks the list against the count GitHub gives: the earlier loops took any short page for the end, so a page that lost half its jobs would have read as "nothing else failed". The check of main read an answer without jobs as no jobs; that is an error now.

**What keeps it.** `tests/a-runs-jobs-are-read-one-way.law.test.ts`: the reader against a GitHub that refuses large pages and one that answers short, and a list of every file that asks for more than thirty. Those read one small workflow of their own (at most 32 jobs). A new one fails the law. The Python reader of the accounting job (`funded/current_ci.py`) has its own stricter contract and was already repaired.
