# tests/a-recovery-notice-is-not-new-work.law.test.ts

A monitor's recovery notice that names the alert it ends (`payload.resolves`) is stored as informational on arrival and points at that alert. The alert keeps its own state. A firing row, or a recovery that names nothing the inbox holds from the same source, still arrives as new.
