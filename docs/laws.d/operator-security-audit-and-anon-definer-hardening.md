# tests/operator-security-audit-and-anon-definer-hardening.law.test.ts

Pins the Wave 3 database security hardening invariants: strictly append-only zero-bypass `smarter_private.operator_security_audit_log` with `service_role`-only `public.fn_record_operator_security_audit(...)` and automatic emergency-freeze/role-change triggers, revocation of `anon`/`PUBLIC` on `fn_tournament_fee_names_its_player()` and sync of `docs/security/anon-executable-definers.json`, plus the native PostgreSQL concurrency and account-closure PII sweep proof.
