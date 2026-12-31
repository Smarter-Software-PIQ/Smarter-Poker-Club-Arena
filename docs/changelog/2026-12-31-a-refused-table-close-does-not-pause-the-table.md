# A table keeps dealing when the database refuses to close it (2026-12-31)

When a cash table is chosen to close, the engine asks the database to cash everyone out. If the database refused one
of those rows, the engine treated the answer as unknown and paused the table for three seconds on every attempt. A
refusal like that undoes the whole request, so the table now deals its next hand and asks again later. An answer that
never arrived still holds the table, as before.
