# tests/the-browser-cases-build-only-what-they-open.law.test.ts

A CSS Beat case waits for a build of the client only if it opens one: the 24 specs that mount the real components themselves run in `css-beats-components`, which builds and serves nothing, and the nine that open the built client run in `css-beats-e2e`. The cases are dealt to the machines by measured time (`scripts/ci/css-beat-shards.mjs`), each to exactly one. Until 2026-12-25 all 20 machines built the client first and one of them carried 811 seconds of cases while another carried 55 (#14417, 20.7 minutes).
