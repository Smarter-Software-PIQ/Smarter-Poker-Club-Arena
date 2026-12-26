# A change is judged by its own files

**What was slow.** #14424 changed 7 page files. Its last check to finish was a
13-minute engine throughput simulation. #14479, a larger page change on the same
afternoon, skipped it.

**Cause.** GitHub checks out a test merge of the pull request and main as it is
now. The TypeScript check and both runtime probes compared that merge with
`pull_request.base.sha`, the main commit the event names, which can be hours old.
Other agents' merges in between counted as this pull request's files: 511 instead
of 7. Of 15 runs on December 25, 4 were read too wide (511 for 7, 466 for 32, 34
for 21 and 12 for 8). The busier main is, the more often it happens. The page
test selection had the same root in another form: when main had moved it could not
prove the checkout and ran everything.

**Fix.** `testedBase` in `scripts/ci/classify-ci-changes.mjs`: the comparison is with the first parent of
the test merge, believed only when the second parent is the pull request's head.
Anything else keeps the event's base, which runs more, never less. No check was
removed and no rule for what a file needs was changed.
