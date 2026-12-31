# The Pull Requests Are Looked After, And So Is The Road They Take

Four things that nobody was told.

## 1. A Pull Request That Passes And That Nobody Merges

**What happened.** On December 31 there were 145 open pull requests. The hourly watch named
the red ones. #15208 had passed every required check 12 hours earlier and #15331 4 hours
earlier, and nothing would merge them. 45 more had not been touched for over three days.

**Why.** The watch asked "is it red?". A finished pull request that nobody merges is not red.

**Now.** The same watch asks for the required checks as well. One issue, labelled
`waiting-pull-requests`, is rewritten every hour: each line is a pull request, how long it has
waited, and the next step. The production alerts hear of each head once, in the row they
already had for the red ones. It merges and pushes nothing.

## 2. Two Pull Requests That Change The Same Lines

**What happened.** #15357 and #15362 rewrote the same six lines of `IdentityDNA.ts` within ten
minutes. The second author learned it at the merge.

**Why.** `who-else.mjs` refuses the first push of a branch that changes the same lines as
another. It fetched only `agent/`, `claude/` and `codex/`; #15357 was `perf/first-load-headroom-1230`.
A quarter of the last 300 pull requests came from names it never read. It also compared by
trying the merge, and the same edit made twice merges without a word.

**Now.** Every branch is read except those that hold a copy, and an equal edit counts. Replayed
on the two real commits, the first push of #15362 is refused and names #15357's branch. When a
pull request opens or gets a push, `two-pull-requests-one-change.yml` writes one comment on it,
renewed in place, that names the others.

**Measured** on the 600 pull requests of December 27 to 31: 182 share a file with another open
one. 15 would be told, 14 pairs. Git itself cannot merge 11 of the pairs, one is the same
work in two pull requests, and 2 were false alarms.

**Found on the way.** Leaving `main` out of that fetch with `^refs/heads/main` leaves it out of
the line that updates `origin/main` too, and `--prune` then deletes `origin/main` from the shared
clone. The comment in the script and a test on a real repository keep it from coming back.

## 3. How Fast It Was Yesterday

**What happened.** The time from an opened pull request to a merge was worked out by hand twice in
two days, with nothing to compare it to.

**Now.** One issue, labelled `pipeline-speed`, holds a line for each Chicago day (45 are kept): opened to
merged, a passing run, merge to live, runs cancelled, the most runs that waited, and the World
Hub's opened to merged. A day a run missed is measured later. When the median of seven days is a
quarter above the seven before, and by enough minutes to matter, `PipelineIsSlower` goes to the
production alerts once and closes itself.

## 4. The Undo Of A Bad Client Is Practised

**What happened.** #15273 gave the undo a drill. It ran only when somebody changed those files.

**Now.** The first hourly run of a Chicago month without a pass runs it. The question is "has this
month passed?", never "is it the 1st?", so a missed run loses nothing; a failure is tried again a
day later. An issue labelled `undo-practice` opens on a failure or after 35 days without a pass, and
closes on the next pass.

**It cannot touch the live site.** The job has no environment, so no secret, a token that only
reads code, and a network of its own that holds nothing but the machine's loopback address.

## What Stops It Coming Back

`tests/the-pull-requests-are-looked-after.law.test.ts`, on recorded answers of GitHub, 502s included:
who is listed and who is not, one issue and never two, half an answer is no answer, and what each
job may write. `tests/who-else-is-in-these-files.law.test.ts` holds the push to its new rule.
