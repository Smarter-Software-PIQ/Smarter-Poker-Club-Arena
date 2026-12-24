# The Laws Check Has Its Files Before The Merge Starts

"Laws pass on the merge with current main" answered COULD NOT TELL on #14036, #14107 and #14028 ("upload-pack: not our ref ... could not fetch ... from promisor remote") and kept saying it until the branches changed. No law had run.

**Cause.** The job checks out history without file contents, so git fetched contents in the middle of `git merge`. Git 2.56.1 (the runner's version) can add a file the merge has just written to that fetch, when that file's hash shares its first byte with one git looked up earlier. GitHub does not have the file, refuses the request, and the real files in it are lost with it. It depends on hashes alone, which is why the same pull request failed every time and a new commit cured it. Reproduced with git 2.56.1 on a two-commit history; git 2.43 and 2.50 merge the same history.

**Fix.** `fetchContents` in `scripts/ci/laws-on-current-main.mjs` fetches what the trees of main, the head and their base are missing before the merge, checks that nothing is missing, and the merge runs with git's own fetching off. A fetch that fails is asked again; a file that stays missing still ends as COULD NOT TELL.

**Test.** `tests/a-laws-verdict-renews-itself.law.test.ts`, section 3b, merges such a history from an origin that refuses any fetch `git merge` starts. It fails on the old script with any git version.
