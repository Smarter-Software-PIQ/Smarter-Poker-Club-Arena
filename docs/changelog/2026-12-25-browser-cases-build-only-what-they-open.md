# Browser cases build the client only when they open it

Law: `tests/the-browser-cases-build-only-what-they-open.law.test.ts`.

**Measured** on #14417 (run 51814820185, 20.7 minutes, a change to one client page):

| CSS Beat, 20 machines                      | Each              | Together |
| ------------------------------------------ | ----------------- | -------- |
| Building the client                        | 337 to 454 s      | 115 min  |
| Checkout, packages and browsers            | about 100 s       | 33 min   |
| Running cases, ten general machines        | 55 s to **819 s** | 52 min   |
| Running cases, ten portrait machines       | 32 s (2-3 cases)  | 5 min    |
| Step gates (Studio, Lightning, moved seat) | on five machines  | 16 min   |

## Why It Broke And How

1. **The suite outgrew the reason for the build.** The first CSS Beat specs opened the built client, so the job built it.
   Later specs mount the real components themselves with esbuild and `page.route`, because that is faster and exact. They
   were named in the same command. By December 24 of the 33 never opened the client, and all of them waited for it, on
   every machine the job was ever split across. Splitting it from 1 to 10 to 20 machines multiplied the build.
2. **Cases were cut by count.** Playwright's `--shard` gives each machine the same number of cases. The thirty WebKit
   cases of the live seat scene take 24 seconds each and all fell into general shard 8. That one machine set the finish
   time. Two hard-coded shard numbers in `playwright.config.ts` were meant to give the heavy cases fewer workers; as
   cases were added the heavy ones moved to other shards and the numbers stayed.

## The Fix

- `css-beats-components` (eight machines): the 24 specs that never open the built client. No build, no preview, starts at
  once.
- `css-beats-e2e` (four machines): the nine specs that open it and the eight step gates, one balanced group each.
- `scripts/ci/css-beat-shards.mjs` deals the cases by measured seconds (`css-beat-weights.json`), longest first to the
  least loaded machine, and hands Playwright its list. Heavy cases keep two workers wherever they are dealt.
- `css-beats-gate` ("CSS Beat E2E", required) needs both jobs and the Diamond playfield.

Every case, project, retry, budget and step gate is unchanged: 1,273 beat cases in 33 specs before and after.

## Why Production Build Still Builds On Its Own

The two builds are not interchangeable. The browser harness is built with placeholder Supabase values and with
`VITE_CUSTOMIZATION_TEST_HARNESS` and `VITE_FINANCIAL_DECISION_TEST_HARNESS`, which add routes no player may receive
(`tests/one-build-three-suites.law.test.ts`). `Production Build` measures the bundle players download: its size, its entry
chunk list and its route budgets. Vite inlines both sets of values, so the files differ. One build cannot serve both without
either measuring the wrong bundle or testing one without its harness. What went is the 20 copies of the harness build: a
client change now makes four.

## Hardening

1. A spec that names the built client's address, a page of it or a file in `dist/` fails the law in the components job, and
   one that names none fails it in the other. Put in the wrong job anyway, it meets an address nothing answers on and
   fails; it cannot fall back to the deployed site.
2. Each case is dealt to exactly one machine, no machine is dealt nothing, and what Playwright selects must equal what was
   dealt before anything runs.
3. Weights only balance. A new case without one runs with the default; a stale one costs time, never coverage.
4. A change to the deal, the weights or the report reader runs the browser suite and the client suite.
