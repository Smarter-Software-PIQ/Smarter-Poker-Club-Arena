# tests/the-browser-event-log-keeps-seven-days.law.test.ts

Browser events older than seven days are found by index, oldest first, and removed twice an hour: more in a day than the worst day ever wrote, so the clean-up can always catch up.
