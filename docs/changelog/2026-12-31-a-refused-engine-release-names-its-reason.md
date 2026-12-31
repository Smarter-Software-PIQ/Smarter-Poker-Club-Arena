# A refused engine release names its reason

Rebuilt from #13195.

**What happened.** When the host refuses an engine release, the saved record and
the daily summary said only "failed at stage observe (exit 1)". The last 21 days
hold three such records. The real cause was readable only in the run's log.

**Why it broke.** The last step that watches the host reports its own failure, and
the host's first refusal line, printed earlier, was never copied into the record.

**The fix.** The record now carries the host's first refusal line, up to 200
characters. A failure with no such line reads as before.

**What stops it returning.**
`tests/a-refused-cutover-receipt-names-the-host-refusal.law.test.ts` runs the
workflow's own script against sample logs.
