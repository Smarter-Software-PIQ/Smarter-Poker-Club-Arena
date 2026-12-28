# tests/a-machine-without-the-code-gets-one-more-try.law.test.ts

A pull request's CI run that failed only because a machine could not download the code is run again once, on another machine, by the estate App. A run with any real failure, a second attempt, or a commit the pull request no longer has is never run again.
