# Engine and Backup diagnostics retain public connection evidence

On December 9, public health probes failed with `SSL_ERROR_SYSCALL` while the
same engine continued serving private health checks. The domain had expired
and was renewed. Later failures could not be assigned to a particular hop:
the retained evidence did not identify the address reached by the TLS client.

The existing manual read-only diagnostic now records one current DNS lookup
and verified HTTPS request from the engine host and one from Backup. Each
sample retains the actual connected peer, TLS and HTTP outcomes, timings,
and whether curl reported a proxy. A failed handshake with a zero certificate
verification result never counts as a successful response. Missing metadata
and older curl builds remain explicit unknowns.

The samples are labeled current-time observations, separate from the requested
historical log window. They cannot prove where an earlier failed probe went.
This supplies missing diagnostic evidence; it does not claim to repair DNS
propagation or registrar renewal.

The workflow uses the existing pinned host keys and secret, one fail-closed SSH
attempt per host, and the same source collector. Both result files are retained
if the Backup read fails. There is no new schedule, resolver pin, certificate
bypass, host configuration write, engine restart, or raw log export.

Regression cases exercise the real collector with bounded process fixtures,
including TLS and DNS errors, timeouts, missing binaries, malformed metadata,
proxy handling, and workflow pin/retention wiring. The same suite fails on the
parent collector and passes on the changed collector. Actual hosted execution
and its observed output remain required before this diagnostic is called live.
