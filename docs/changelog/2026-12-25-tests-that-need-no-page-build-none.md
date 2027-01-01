# Tests that need no page build none

**What was slow.** Client tests are the last thing a publish waits for. Each of
5,594 test files built a browser page (happy-dom) and loaded the React testing
tools, and about 1,800 of them only read files or run scripts.

**What changed.** `vitest.config.ts` has two projects. `page` is the suite as it
always was and takes every file by default. `no-page` takes only the files that
`scripts/ci/tests-without-a-page.mjs` can follow from end to end: every import is
Node, `vitest`, `yaml`, `typescript` or another repository file of the same kind,
none is under `src/`, none is computed, and no page word appears in any of them.

**Why it is safe.** The list is only a speed-up and nothing trusts it. In the
no-page project every global that a page adds or replaces throws when repository
code reads it, `typeof` included, and loading app source or another package
throws too. Each is also noted, so a test that catches the error still fails. A
test fixes it with `// @vitest-environment happy-dom` on its first line.

The 2026-08-23 attempt made `node` the default and broke 180 of 259 files. This
one changes no default.

**Measured** on 60 of these files, one machine, twice each way: 38 CPU seconds
against 51. Same files, same tests, same results.

`--exclude` on the command line reaches only Vitest's root configuration, never
projects, and the focused client selection depends on it, so the configuration
passes it on to both.
