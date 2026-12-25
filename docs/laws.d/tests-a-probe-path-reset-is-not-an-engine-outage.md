# tests/a-probe-path-reset-is-not-an-engine-outage.law.test.ts

The outside engine watch attributes a TLS reset faster than half of a Caddy-answered reference round trip to its own network path, declares no outage while every failure is such a reset and the engine's leases are fresh, and still pages on any other failure or a stale lease (2026-12-09 incidents 52 to 68).
