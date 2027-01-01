# tests/non-release-server-scripts-are-unreferenced-by-release-surfaces.law.test.ts

`scripts/ci/read-engine-prequalification.py` keeps `server/scripts` in `CONTROL_INPUTS`, preserves AST-parseable literal constants, lists every script the cutover runs in `RELEASE_SERVER_SCRIPTS`, and, by a direct whole-word reference search independent of the closure walk, no `server/scripts` file outside `RELEASE_SERVER_SCRIPTS` is referenced by any engine release workflow, `server/Dockerfile`, `server/standby/**`, release CI helper or listed release script (O9, 2026-11-22; allow-list 2026-12-26).
