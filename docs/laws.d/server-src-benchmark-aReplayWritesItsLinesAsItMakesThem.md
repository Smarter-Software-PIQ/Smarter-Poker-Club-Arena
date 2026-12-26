# server/src/benchmark/aReplayWritesItsLinesAsItMakesThem.law.test.ts

The memory-on replay (`server/scripts/horse-memory-replay.ts`) writes each output line as it is made: 320 MB of lines pass through a 96 MB heap, the file is byte for byte the meta line and then every line in order, and the script keeps no list of lines.
