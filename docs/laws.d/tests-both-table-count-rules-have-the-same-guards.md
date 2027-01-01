# tests/both-table-count-rules-have-the-same-guards.law.test.ts

`EngineTableCountAnomaly` is two rules with one name: a loss of 12 tables or more is heard after 15 minutes, a loss of any size after 40. They share every comparison and guard, and the second is silent while the first fires.
