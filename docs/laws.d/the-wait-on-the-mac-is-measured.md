# tests/the-wait-on-the-mac-is-measured.law.test.ts

2026-12-25: agents had waited up to 66 minutes for their turn to push and nothing measured it, because the push-to-live record starts when GitHub sees the push. The law pins that `scripts/agent-push.sh` writes one line for each push that landed, failed or was refused, that writing it can never change the push, that it names no branch, path or commit, that `node scripts/push-to-live.mjs` prints the median and longest wait and says when one is over budget, and that an absent or broken record is never shown as zero.
