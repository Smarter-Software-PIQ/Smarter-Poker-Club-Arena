# server/src/engine/aSeatListIsNeverOlderThanAMove.law.test.ts

A roster read ahead of the next deal is thrown away the moment the table reaches its pause gate, because a seat can leave a live table only while it stands there; a table that never paused keeps the early read.
