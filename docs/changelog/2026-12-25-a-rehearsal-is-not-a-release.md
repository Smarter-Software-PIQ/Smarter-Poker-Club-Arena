# A rehearsal is not a release, and the docker stand-in starts no interpreter

## Post-Deploy E2E 51885468795 (8:41 PM Chicago, December 25)

- **Why.** #14438 added a client undo to the publisher. Its rehearsal ran after the merge and changed nothing for players. The gate in `post-deploy-e2e.yml` had no such case, took it for a broken publication and failed.
- **Fix.** A rehearsal whose own steps prove that players were not changed has nothing to certify. An undo that did move players still fails here, and now says so.
- **Stays fixed.** `tests/unit/postDeployGateCancelledPublisher.test.ts` runs the gate on both, and fails if the undo job or its steps are renamed.

## The daily break law under load

- **Why.** `tests/operations/database-maintenance-reservation.test.py` stood in for `docker` with a Python script. On a loaded machine, starting that second Python could outlast the production limit on a docker read.
- **Fix.** The stand-in is one shell builtin. The production limit and every assertion are unchanged.
- **Stays fixed.** A case runs the stand-in with an empty PATH, where only a builtin can answer.
