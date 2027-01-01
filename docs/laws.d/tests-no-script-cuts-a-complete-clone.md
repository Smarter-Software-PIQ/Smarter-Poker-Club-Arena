# tests/no-script-cuts-a-complete-clone.law.test.ts

A script or test that fetches with `--depth`, `--shallow-since`, `--shallow-exclude` or `--deepen` asks `git rev-parse --is-shallow-repository` first and never cuts a complete clone, because every worktree of the shared clone loses its history with it. The five that did are run on real complete clones; a new unguarded one is refused.
