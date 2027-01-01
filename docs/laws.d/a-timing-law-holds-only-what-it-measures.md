# tests/a-timing-law-holds-only-what-it-measures.law.test.ts

A server test file that measures real time runs alone in one worker, so everything else in it runs alone too. No timing law may have a recorded time above three minutes, and a new one with no recorded time may not give a test more than 15 minutes; a long comparison moves, unchanged, to a law file of its own, where it runs in parallel. There is no exemption list.
