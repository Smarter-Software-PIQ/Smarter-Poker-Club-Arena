# tests/a-waiting-check-ends-for-a-newer-release.law.test.ts

Post-Deploy E2E runs one check at a time, because its browsers share test
accounts. As the last thing it does while it holds the queue, every run of
post-deploy-e2e.yml ends the waiting checks that have nothing left to say
(`scripts/ci/retire-replaced-production-checks.mjs`). The law pins what that may
never do: end the newest proven check, a check of a publisher that failed, was
cut off half way or undid a release, an engine certificate, a request a person
made, a run that has started, a check of the queue this run does not hold, or
anything that cannot be read. It evaluates the real `run-name` and queue
expressions, so a title the reader no longer understands is red here and not a
silent return of the pile.
