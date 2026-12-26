# The freeze signal is proved on PostgreSQL (2026-12-25)

#14434 gave the emergency money freeze a live signal. Its tests read the text of
the migration; none ran it. The new law test runs the shipped file on a scratch
PostgreSQL: one signal when a freeze opens, one when it clears, none for an
unrelated edit, readable by signed-in players only, not sendable by them, and a
failed send leaves the freeze in place. Production's own freeze is not touched.
