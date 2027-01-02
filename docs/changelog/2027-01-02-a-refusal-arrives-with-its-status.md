# A refusal arrives with its status (2027-01-02)

**What the player saw.** "Your Action Was Not Accepted. Please Review The Table And Try Again." with no reason.

**Cause.** The engine always sends a reason with a refusal. In the 60 hours to January 2 the client filed 30 refusals of
`/action` without one. All 30 were on Android, and most sit within seconds of a lost connection or a timed-out read. The
status of the answer had arrived and the body behind it had not, so the client knew only "refused". It rightly does not
send a refused bet again to recover the text.

**Change.** Every 400 from the engine carries its code and its sentence in two headers, `X-Refusal-Code` and
`X-Refusal-Reason`, which arrive with the status. The client reads them when the body is lost, shows the engine's own
sentence and files the refusal under its real code. The body is unchanged. Against an engine without the headers the
client behaves as before.

**Not claimed.** The link is still weak: an answer that never arrives at all is still "Could Not Be Confirmed".

Tests: `server/src/http/aRefusalArrivesWithItsStatus.law.test.ts`,
`tests/an-action-that-did-not-arrive-is-sent-again.test.ts`.
