# The main-health issue names what is red now (2026-12-31)

**What happened.** The first audit after #15419 found nothing past the threshold and left
#15372 as the run before had written it, naming two workflows that had been repaired.

**Why it broke.** The issue was written when something alarmed and closed when everything
was green. In between, with only a young failure on main, no step touched it. That was
harmless while people read it; since #15419 each production alert is read from its text,
so a repaired workflow would have stayed an open alert.

**What stops it returning.** When nothing alarms and not everything is green, the same
step rewrites the issue with the current report. The law runs the step itself, with a
stand-in for `gh`, for both answers:
`tests/a-red-workflow-says-why-and-is-paged.law.test.ts`.
