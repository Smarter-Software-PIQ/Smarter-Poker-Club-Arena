---
group: Process Defects Found On The Way
options: [holdemFlopTurnClosingRaiseCallIsPriced, holdemRiverRaiseIsPricedWithTies]
kind: process
guards: [tests/unit/gradedCodeTouch.test.ts]
---

### A Graded Table Could Not Be Held To The Comment Rule (shm-store4, 2026-12-28)

- Symptom: `tests/unit/gradedCodeTouch.test.ts` adds a line of code (must stop) and a `//` comment (must pass) to every graded file of every option that claims "Evidence MET". An option whose graded files include a `.json` table could never pass: JSON has no comments, so the table no longer parses and the guard rightly stops. `holdemFlopTurnClosingRaiseCallIsPriced` is the first such option.
- Why and how it got there: the test was written when every pinned option's graded files were TypeScript. `holdemRiverRaiseIsPricedWithTies` names a table too, but its file says "Evidence NOT MET", so it was never tried.
- What the guard did with a table (read first, before any change): a changed number moves the hash and stops; an added comment, an emptied file and a missing file are errors and stop. White space alone (an empty line, another indentation, other line ends) passed: the hash reads lines trimmed. It moves no number, but nobody had said that a table may change at all.
- Fix, only stricter: a graded `.json` must be in the one layout Prettier writes (`firstLineOutOfLayout`), so its white space follows from its hashed lines and any changed byte either moves the hash or is refused. No recorded hash moved; all 54 tables of the engine have that layout. Code files are read and tested exactly as before.
- Guard: the test tries eleven changes on every graded table (one number, a line of code, a comment, five of white space, one line, emptied, deleted or renamed) and names those that pass. It is shown red on a guard that does not see a changed number, and on the guard as it was.
- Gap (open): a graded table is held only while an authority file that says "Evidence MET" names it, as for code.
