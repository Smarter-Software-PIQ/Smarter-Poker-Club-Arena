# A Finished Install Is Not Ahead Of The Next One

**What broke.** After the 4:00 PM CST cutover on December 17, twenty-one pull requests merged and 34 migration installs were
sent. GitHub runners were short. Run 50170034194 committed its file and drained five more by 4:18:47 PM, then sat queued on
its last job, the Backup wakeup, waiting for a runner. Every later install counted that whole run as still ahead. Run
50170165158 waited its full 900 seconds and was refused at 4:35 PM with nothing sent; its refusal report then queued for a
runner too and held the files behind it the same way. Each file takes about three seconds to install. While they wait, no
commit that carries them can be certified, so the next cutover has less to ship.

**Why.** The queue asked GitHub for earlier runs that were not `completed`. A run is completed only when every job in it has
ended, including two that install nothing.

**The fix.** The queue loop of `.github/workflows/apply-merged-migration.yml` reads earlier runs oldest first and asks each
for its `Apply ` job. A run whose install has finished is not ahead. A run still installing, not yet started, or whose jobs
cannot be read stays ahead, so files still install one at a time in order.

**What stops it coming back.** `tests/a-finished-install-is-not-ahead.law.test.ts` runs the workflow's own loop against a
stand-in GitHub with the December 17 shape, with an install still going, and with unreadable answers.
