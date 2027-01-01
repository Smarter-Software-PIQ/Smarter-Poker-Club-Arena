# tests/a-sealed-release-is-logged-as-sealed.law.test.ts

The engine cutover log calls a sealed release SEALED even when the check after the swap fails, and stops calling it a seal only when the host accepted a rollback (2027-01-01).
