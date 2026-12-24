# server/src/engine/aRefusedHandIsReleasedByTheRealSave.law.test.ts

A prepared hand the database refuses (a table asked to break, a moved player)
leaves the table between hands: its permit is gone and it can park. Driven
through the real `retainOriginalBatch`, whose in-flight flag stayed raised after
a refusal and froze a satellite for ten minutes on 2026-12-24. A save with no
answer still fences the table.
