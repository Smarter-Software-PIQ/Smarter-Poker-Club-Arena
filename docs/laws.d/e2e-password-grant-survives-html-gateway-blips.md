# tests/e2e-password-grant-survives-html-gateway-blips.law.test.ts

Post-deploy E2E direct password-grant session acquisition (`tests/e2e/support/passwordGrantSession.ts`, used by `tests/e2e/production-first-run-iphone.spec.ts` and `tests/e2e/global-setup.ts`) reads raw text before parsing JSON, retries transient upstream 5xx/429/HTML gateway responses across a bounded backoff window without throwing `SyntaxError`, fails fast on 4xx credential refusals, and formats terminal errors with `[HTTP <status>]` for `scripts/ci/classify-live-entry-checks.mjs`.
