# Consumers of the shared opponent read

One file per consumer option: `<option>.json`

    { "option": "<Horse option name>", "stats": ["omaha.cash.threeBet"], "files": ["server/src/engine/<file>.ts"] }

- `stats`: ids declared in `../OpponentKnowledge.ts` (`OPPONENT_KNOWLEDGE_STATS`).
- `files`: every source file of the option that reads an opponent. Each must import `decisionOpponentKnowledge` and may
  not call a thin `HorseMind` accessor of a declared statistic's kind (`OPPONENT_KNOWLEDGE_THIN_ACCESSORS`).

The law `aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts` reads this folder. A new consumer adds its
own file and edits no shared list. Guide: `docs/HORSE-SHARED-OPPONENT-READ.md`.
