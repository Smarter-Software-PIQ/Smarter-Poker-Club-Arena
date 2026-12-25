# tests/one-shared-github-status-feed.law.test.ts

scripts/gh-status.mjs reads GitHub once every three minutes for every agent, starts nothing by itself, and never prints an answer it could not refresh without saying so.
