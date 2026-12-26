# Publication admission checks out one commit

Every merge waited for the `admit` job before its client build and its sixteen
test runners could start. That job fetched the history of every branch head
(1,579 of them) to answer a question it only asks when the live site already
serves the exact commit being published, which a new merge never does. Measured
on 66 publications of December 24 and 25: 19 of the job's 28 seconds.

`admit` now checks out one commit. The proof fetches the target's own history
itself, at its first question that needs it, so a rerun of an already published
commit still stands down exactly as before. A fetch that fails means "not
published", the full build, test and publish path.

No check, proof or safeguard changes. `tests/admission-checks-out-one-commit.law.test.ts`
runs the real script against a real one-commit checkout.
