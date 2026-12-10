# tests/readiness-asks-whether-an-engine-change-is-owed.law.test.ts

The three-hourly readiness note (`scripts/release/three-hourly-readiness.py`, posted by `stage-engine-release.yml` on issue #11599) reads the engine-runtime diff with the exact pathspec Stage owes a release on, and says NO CHANGE instead of READY when protected main carries no engine change past the serving engine.
