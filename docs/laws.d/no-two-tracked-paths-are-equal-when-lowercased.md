# tests/no-two-tracked-paths-are-equal-when-lowercased.law.test.ts

No two tracked paths may be equal when lowercased. A Mac disk keeps `Horseany.json` and `horseany.json` as one file, so a checkout that holds both always shows an edit nobody made. On December 31 2026 #15493 tracked two such pairs in `docs/standalone-parity.d`; `scripts/agent-push.sh` then refused every push from a Mac worktree with current main, and the parity check there read one file of each pair. Rename one of the two so the names differ by more than upper and lower case.
