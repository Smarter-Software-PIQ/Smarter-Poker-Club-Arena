# Two Tests That Stopped Every Update Are Laws

**What happened.** From 11:23 AM to 12:14 PM Chicago, no Club Arena update could be published. #15662 merged at 11:22:06 and #15723 at 11:23:13. Both changed the job name in `club-pages-after-publish.yml`, each with a test of its own: one test asked for the name `pages`, the other for `Open every club page on the published site`. Each was green alone. Together, one of them had to fail, and a publish runs every test.

**Why nothing stopped it.** `Laws pass on the merge with current main` tries each change against the newest main, but only its `*.law.test` files. Both of these were ordinary tests.

**The fix.** Both are laws now. When main gains a change to either, every other open change is tried against it again, and the second of the two is refused before it merges.

**What this does not cover.** Another 222 ordinary tests read a workflow file. Two changes that break each other through one of those could still do this. The publish still refuses, as it must.
