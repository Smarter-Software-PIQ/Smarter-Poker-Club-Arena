# 2026-12-11 Security lane X1: per-app Supabase secret key (engine and CI)

Supabase issues named secret API keys (`sb_secret_...`) beside the legacy `service_role` JWT.
So that each app can hold its own key (and the shared legacy key can later be disabled):

- Engine: `server/src/config/supabaseSecretKey.ts` prefers `SUPABASE_SECRET_KEY` (only an
  `sb_secret_` value; a publishable or malformed one is refused and never printed) and falls
  back to `SUPABASE_SERVICE_ROLE_KEY`. `server/src/installSupabaseSecretKey.ts` installs it
  under the legacy name and is the first import of `index.ts` and `privateRecordGateway.ts`,
  so every module-load reader sees it; `services/supabase/client.ts` resolves it directly.
  Ships with the next certified engine cutover.
- CI: 27 workflows now pass `${{ secrets.SUPABASE_SECRET_KEY || secrets.SUPABASE_SERVICE_ROLE_KEY }}`.
  Left unchanged on purpose: the four release-control workflows (`engine-release-prequalification`,
  `stage-engine-release`, `auto-deploy-hetzner`, `backup-engine`; change them in a merge window)
  and workflows whose bytes are pinned by tests (`gto-v31-qualification`,
  `production-integrity-audit`, `applied-migrations-recorded`, `cert-residue-sweep`,
  `post-deploy-e2e`, `club-create-certification`, `publish-club-arena-transaction`).
- Test: `server/src/config/supabaseSecretKey.test.ts`.
