# tests/a-decoy-credential-alerts-once-and-opens-nothing.law.test.ts

A planted decoy credential is refused like any bad credential and raises
exactly one Production Alert per source per clock hour (component, route,
address hash, user agent; a flood of sources shares one alert per hour). The
registry of which values are decoys lives only in
smarter_private.security_decoy_credentials (service role); no repository file
names a decoy. Migration 20261211234233, native proof
tests/sql/security-decoys-2026-12-11/run.sh, engine wiring
server/src/security/decoyCredentials.ts.
