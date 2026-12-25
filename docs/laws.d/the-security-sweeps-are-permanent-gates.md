# tests/the-security-sweeps-are-permanent-gates.law.test.ts

The 2026-12-10 manual security sweeps are permanent: the required credential_gate runs a pinned, checksum-verified gitleaks over every commit a change adds (after proving it refuses a generated key), and no migration from 20261211010000 on may add a SECURITY DEFINER routine without SET search_path, a table grant to anon/PUBLIC, or a public table without ENABLE ROW LEVEL SECURITY, unless the statement names its reason with `-- security-ok:`.
