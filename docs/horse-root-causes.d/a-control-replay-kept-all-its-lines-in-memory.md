---
group: Process Defects Found On The Way
options: []
kind: process
guards: [aReplayWritesItsLinesAsItMakesThem.law.test.ts]
---

### A control replay kept all its lines in memory (identity44, 2026-12-25)

- Symptom: the sweep41 family B stage stopped at 6:20 PM Central with "control replay failed". The grade guard recorded `FATAL ERROR: Ineffective mark-compacts near heap limit`. The people replay of the same stage had passed.
- Why: `horse-memory-replay.ts` pushed every output line to an array and wrote the file at the end, because the first line (`meta`) is known only then. A line is about 29 KB with ten arms and three seeds. 22,485 people nodes made 653 MB; 111,599 control nodes would make about 3.2 GB on top of the memories the replay itself holds, in a heap of 8 GB.
- What it cost: 2 hours 45 minutes of the stage, and a second start that could only fail the same way. No value was read and the window was not used.
- Fix: `ReplayLineFile` writes lines to `<out>.body` in 4 MB pieces, then joins the meta line and the body. The file is unchanged byte for byte.
- Guard: `aReplayWritesItsLinesAsItMakesThem.law.test.ts`: 320 MB of lines through a 96 MB heap, where an array of the same lines dies.
- Gap (open): a verdict program that reads the whole output file into memory meets the same size again. Read it line by line and keep only the arm in hand.
