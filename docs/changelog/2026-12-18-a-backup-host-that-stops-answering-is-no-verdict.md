# A Backup host that stops answering is no verdict (2026-12-18)

At 4:50 AM Chicago on Dec 18 the Backup host stopped answering in the middle of
certifying f1247e4c, in the same second the live engine went dark (a provider
outage, not the build). The run published `failure` "Backup Engine refused: see
run", which reads as a refusal of a build that was never judged and keeps it
from being retried.

The certify step now keeps ssh's own exit status. When ssh itself lost the
host (exit 255, a transport message at the end of the session, no certificate
printed), the verdict is `error`: "the Backup host stopped answering
mid-certification (host down, not this build)". It never replaces a success,
and the next cycle certifies again once the host is back. A certificate, a
failed policy or a failed refresh still publishes a refusal.

Law: tests/a-backup-host-that-stops-answering-is-no-verdict.law.test.ts.
Tests: tests/operations/backup-step-helpers.test.py (six cases from the real
Dec 18 session).
