# tests/a-break-records-its-own-end-as-it-ends.law.test.ts

The break row's delete leaves its start and end behind in the same transaction and fn_ca_engine_live_minutes reads them, so no watch counts a maintenance break as stuck play in the moment before the log is written.
