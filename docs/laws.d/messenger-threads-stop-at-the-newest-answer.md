# tests/messenger-threads-stop-at-the-newest-answer.law.test.ts

fn_messenger_accounting_threads answers each question at its newest row and passes over unreachable invoice rows with index reads, never evaluating visibility for every message of a thread: the full scan cost 1.9 to 3.0 s per long thread on a 20-second World Hub poll and starved PostgREST's pool until cash deals waited 2.7 to 4.0 s (2026-12-17).
