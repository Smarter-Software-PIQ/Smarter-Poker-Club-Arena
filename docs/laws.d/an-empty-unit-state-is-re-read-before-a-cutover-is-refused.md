# tests/an-empty-unit-state-is-re-read-before-a-cutover-is-refused.law.test.ts

In the "any" mode `newer_release_in_flight` re-reads an empty systemd ActiveState at most 5 times a call, 2 seconds apart, through the legacy entry clock, before `refuse_foreign_floor_owner` may call ownership unreadable; a state that is not empty is acted on at the first read and a state that stays empty still refuses (after the 2026-12-10 07:00 CST cutover was refused one second into a systemd re-exec).
