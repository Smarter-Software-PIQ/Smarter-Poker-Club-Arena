# Two agents never build the same lines (2026-12-28)

This morning two chats found the same jackpot fault and each built the fix (PRs 14888 and 14890). The
push hook told the second one who else was in the file. It was one line among fifty and nobody read it.

The first push of a branch is now refused when another lane's branch from the last day changes the
same lines. The agent reads that pull request, then drops the work or names the branch in a commit
line, `Coordinated-with:`. Working in the same file on other lines is not affected: across 34 open
pull requests, three pairs met on the same lines.

Pinned by `tests/who-else-is-in-these-files.law.test.ts`.
