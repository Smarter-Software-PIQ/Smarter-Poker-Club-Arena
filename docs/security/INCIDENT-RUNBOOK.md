# Security incident runbook (one page)

Written 2026-12-11 (security programme, lane X2). Owner: Dan. Every agent and
operator uses this page in an incident; World Hub and Club Commander link here.
One database (Supabase project `kuklfnapbkmacvwxktbh`) serves all three apps,
so steps A and B act on all of them at once.

Order: **A freeze money, B sign everyone out, C rotate keys, D maintenance mode
if the site itself is the problem, E tell people.** Write each step's time,
actor and result into the incident (or `COORDINATION-INBOX.md`) as you go.
Never paste a secret into an issue, a chat or this file.

## A. Freeze every chip and seat movement

**What it does.** `fn_ca_emergency_money_freeze_open` (migration
`20261211141935`) opens one row in `ca_emergency_money_freeze`; while it is open
`fn_platform_frozen()` is true, so every guard that already holds money still
during a maintenance break holds it now: the `zz_freeze_guard` triggers on the
money and seat tables (refused with SQLSTATE `55006 PLATFORM_FROZEN`), the entry
doors, and retained-hand resumption (the engine treats that as a wait and
resumes the hand at the thaw). It burns no deadline and touches no maintenance
row. It raises a **critical** `financial_alerts` row on open and on clear.
Horses and humans are frozen identically (the guard is per table, not per player).
While it is open a refused write reads `PLATFORM_FROZEN: the platform is on a
scheduled maintenance break ... it will succeed when play resumes`: that is the
shared guard's wording, and it is expected during an emergency freeze too.

**Limit, stated plainly.** The guard lets the **service role** through (that is
how the engine settles hands in flight during a scheduled break). So the engine,
and anyone holding the service-role key, can still write. If the key may be
leaked, do C1 immediately after A. To stop the engine dealing as well, use the
existing operator floor control (engine `POST /admin/platform-control`,
`{ domain: "floor", action: "pause" }`, audited through
`fn_ca_engine_operator_command`; the Club Arena operator console sends it), or
let the next scheduled cutover's drain park the tables.

**Run it (any one of these; all are idempotent).** The functions accept a JWT
caller only when `profiles.role = 'god'` (anyone else gets `not_owner`); a
service-role caller and a trusted database login (SQL editor, psql) are also
accepted, and the alert names which one acted.

1. SQL editor / psql / Supabase MCP `execute_sql`, signed in as the project owner:

   ```sql
   SELECT public.fn_ca_emergency_money_freeze_open('<what happened, 10+ chars>');
   SELECT public.fn_platform_frozen();          -- must be true
   ```

2. Owner route (World Hub; owner account with role `god`, signed in, with a
   current second-factor proof):

   ```
   POST https://smarter.poker/api/emergency/money-freeze
   { "action": "open", "reason": "<what happened>" }      -> 200 { success: true }
   GET  https://smarter.poker/api/emergency/money-freeze    -> { active: true }
   ```

   No cron or machine secret is accepted; the call runs with the owner's own
   JWT, so the database refuses anyone else (`not_owner`, 403). A 503 means
   "outcome unknown": read the status, then retry. **After step B** the
   owner's own session and second-factor proof are void too: sign in again
   and pass the second factor before using this route to clear, or clear
   through the SQL door, which B does not affect.

**Clear it** when the cause is closed (same two doors):
`SELECT public.fn_ca_emergency_money_freeze_clear('<why it is safe now>');`
or `POST ... { "action": "clear", "reason": "..." }`. Check
`SELECT public.fn_platform_frozen();` is false.

**Rehearsed on a local copy, 2026-12-11** (production schema from the Backup
host bundle, local PostgREST and GoTrue, test users only): open by the owner
through PostgREST 0.09-0.19 s, through the World Hub route 0.22 s, through SQL
0.06 s; clear 0.01-0.06 s. While open, a definer door's chip, seat-stack, seat
insert and wallet writes were refused with 55006 and succeeded again after
the clear; service-role writes passed (the limit above); a club owner and a
player were refused `not_owner`.

**Native proof:** `PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/emergency-money-freeze-2026-12-11/run.sh`
loads production's own `fn_platform_frozen`, `fn_refuse_while_frozen` and
`fn_freeze_bypass_active` (md5-checked against production) and proves owner,
admin, player, anon, service role, a definer money door, a direct write, the
second install and clear. Law: `tests/an-owner-can-freeze-every-money-door-on-demand.law.test.ts`.

## B. Sign every user out

```sql
BEGIN;
DELETE FROM auth.sessions;   -- cascades auth.refresh_tokens and auth.mfa_amr_claims
INSERT INTO public.ca_player_session_revocations (user_id, revoked_before, op_id)
  SELECT id, now(), 'incident-signout-<yyyy-mm-dd>' FROM public.profiles
  ON CONFLICT (user_id) DO UPDATE
    SET revoked_before = excluded.revoked_before, op_id = excluded.op_id, updated_at = now();
UPDATE public.user_mfa_factors SET proof_epoch = COALESCE(proof_epoch, 0) + 1;  -- voids admin second-factor cookies
COMMIT;
```

Run as the project owner (SQL editor / psql), not through PostgREST. The
revocation table's `revoked_before` and `op_id` are NOT NULL with no default:
the earlier `INSERT ... (user_id) ... ON CONFLICT DO NOTHING` form failed, and
in the SQL editor that error rolled back the whole step, so nobody was signed
out (found in the 2026-12-11 rehearsal).

Effect, all at once and for all three apps: no refresh token survives, so no
session can be renewed; every money and role door that asks
`fn_caller_session_is_live()` and the engine's socket and HTTP doors
(`fn_ca_player_session_live`) refuse the old access tokens; **plain PostgREST
reads are refused too** (production's PostgREST runs the pre-request hook
`smarter_private.fn_smarter_data_api_pre_request`, which answers
`PT401 SESSION_REVOKED` for a user with a revocation row whose token's session
is gone); GoTrue's `/user` refuses the token; the World Hub admin routes refuse
old second-factor cookies. A fresh sign-in works normally afterwards. If the
JWT signing secret itself may be leaked, an attacker can mint new tokens:
rotate it (C1). Club Commander's derived `x-staff-session` (24 h) dies with
its platform session; to void it at once rotate `COMMANDER_STAFF_SESSION_SECRET`
(Commander `docs/runbooks/staff-session-secret-rotation.md`). The engine and
workers use the service role and are not signed out. Horse accounts are
signed out like everyone else; the engine seats and drives them with the
service role.

**Rehearsed on a local copy, 2026-12-11:** the statement block ran in 0.05 s
for 5 accounts; before it, REST read 200, session door ran, refresh 200; after
it, REST read 401, session door `SESSION_REVOKED`, GoTrue `/user` 403, refresh
`refresh_token_not_found`, World Hub owner route 401. Also in the native proof
`tests/sql/emergency-money-freeze-2026-12-11/run.sh` (section "signout").

## C. Rotate keys (names and places only; values never leave the stores)

Every place below was checked on 2026-12-11 against the code and workflows
that read the name (`git grep` of each repository's main; no value was
read). Rows 11 to 13 and the bold additions were missing from the first
version of this table.

Order is blast radius. After each: update every place listed, redeploy the
consumer, verify, and update the owner Mac's `.env`, `.env.local`, `.env.test`
and `.env.vercel.prod` copies (Dan's 2026-11-17 rule: `.env` is authoritative).

| #   | Secret                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Where it is used                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Verify                                                                                                                                                                                                                                                    |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Supabase JWT signing key / `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, anon key, **and the new API keys `SUPABASE_SECRET_KEY` (`sb_secret_...`) and `SUPABASE_PUBLISHABLE_KEY`**                                                                                                                                                                                                                                                                                                                                                                                                                       | Supabase dashboard (JWT keys / API keys); Vercel envs of `hub-vanguard` and `smarter-poker-commander`; GitHub secrets (World Hub, Club Arena); engine-01 and Backup host env (redeploy through `auto-deploy-hetzner.yml`); workers host env; Open Claw VM; Club Arena client build (`VITE_` anon key only); `SUPABASE_SECRET_KEY` is also read by the engine (`server/src`), 27 Club Arena workflows (GitHub secret), World Hub (`src/lib`, `next.config.js`), Commander and the workers host. Rotating the JWT secret does **not** revoke a secret API key: delete and recreate it under Project Settings, API Keys | `GET https://engine.smarter.poker/health`; World Hub and Commander sign-in; the login-bridge probe. Rotating the JWT secret signs everyone out and breaks the hub-to-Commander probe ticket until both Vercel projects hold the new `SUPABASE_JWT_SECRET` |
| 2   | Database password (`DATABASE_URL`, `SUPABASE_DB_PASSWORD`, `PRIVATE_RECORD_GATEWAY_DB_PASSWORD`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Supabase dashboard; Club Arena GitHub secrets; engine host and private record gateway env                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `apply-merged-migration.yml` read-only run; engine `/health`                                                                                                                                                                                              |
| 3   | `CRON_SECRET`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Vercel (`hub-vanguard` **and `smarter-poker-commander`**, which checks it in `pages/api/health.js` and `pages/api/internal/login-bridge-probe.js`); Open Claw dispatcher VM (`scripts/deploy-openclaw.sh`); workers host; the monitoring stack on Hetzner cron-01 (Alertmanager reads it from a mounted file, `infra/monitoring/alertmanager.yml`); World Hub GitHub secret                                                                                                                                                                                                                                          | the next Open Claw tick returns 200 (`cron_execution_log`), not 401                                                                                                                                                                                       |
| 4   | `INTERNAL_API_KEY`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | engine host env and Backup host env (`server/standby` reads it); Club Arena GitHub secret; callers that post to engine channel routes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | a channel broadcast returns 200                                                                                                                                                                                                                           |
| 5   | `MFA_SESSION_SECRET` (falls back to `SUPABASE_JWT_SECRET`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Vercel (`hub-vanguard`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | then B's `proof_epoch` raise; an admin write asks for the second factor again                                                                                                                                                                             |
| 6   | `COMMANDER_STAFF_SESSION_SECRET`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Vercel (`smarter-poker-commander`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Commander runbook above                                                                                                                                                                                                                                   |
| 7   | GitHub: `GH_PAT`, `GH_ADMIN_PAT`, `VERCEL_UNIQUENESS_PAT`, `AUTOPILOT_APP_PRIVATE_KEY` (GitHub App key), `MONEY_TRIGGER_REPORTER_PRIVATE_KEY`, `NPM_AUTH_TOKEN`, `VERCEL_TOKEN`, `CAPGO_TOKEN`; the Mac `gh` login                                                                                                                                                                                                                                                                                                                                                                                             | GitHub settings (tokens, App keys); repository secrets of the four repos; Vercel account tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | a workflow that uses each one goes green                                                                                                                                                                                                                  |
| 8   | SSH keys: `HETZNER_SSH_PRIVATE_KEY`, `CA_ORIGIN_SSH_KEY`, `CA_RECORD_GATEWAY_SSH_KEY`, `WORKERS_SSH_PRIVATE_KEY`, `OPENCLAW_SSH_PRIVATE_KEY`, `YT_WORKER_SSH_PRIVATE_KEY`, `DEPLOY_MONITOR_WORKERS_SSH_KEY`; the Mac's `ca-engine` / `ca-backup` keys                                                                                                                                                                                                                                                                                                                                                          | each host's `authorized_keys` (add new, deploy, remove old); repository secrets; Mac `~/.ssh/config`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | one read-only workflow per host; never retry a refused SSH (fail2ban, CLAUDE.md 1.2.5)                                                                                                                                                                    |
| 9   | Provider keys: Stripe (`STRIPE_WEBHOOK_SECRET`, API keys), `KYC_WEBHOOK_SECRET`, Prelude (SMS verification), `OPENAI_API_KEY`, `YOUTUBE_DATA_API_KEY`, RevenueCat, `HORSE_PHASE14_QUALIFICATION_SIGNING_KEY`; also `TWILIO_AUTH_TOKEN` (World Hub, Commander, workers, GitHub secret), `RESEND_API_KEY` (World Hub, Commander, workers), `ONESIGNAL_REST_API_KEY` (World Hub, Commander, workers), `VAPID_PRIVATE_KEY` (World Hub, Commander), `FCM_SERVICE_ACCOUNT_JSON`, `LIVEKIT_API_SECRET`, `XAI_API_KEY` / `GROK_API_KEY` (World Hub, Commander, workers), `ANTHROPIC_API_KEY`, Stripe keys in Commander | provider dashboards; Vercel envs; GitHub secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | a webhook delivery succeeds; a verification SMS arrives                                                                                                                                                                                                   |
| 10  | Probe and QA identities (`PROBE_*`, `TEST_USER_*`, `SP_EMAIL`/`SP_PASS`, `*_QA_PASSWORD`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Supabase Auth (reset password); Vercel and GitHub secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | the login-bridge probe is 200                                                                                                                                                                                                                             |
| 11  | `ADMIN_ROUTE_SECRET` (machine credential the admin routes accept)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Vercel (`hub-vanguard`: 24 admin routes and `middleware.ts`; `smarter-poker-commander`); engine host env (waitlist seat push, `server/src/services/waitlistSeatPush`)                                                                                                                                                                                                                                                                                                                                                                                                                                                | an admin route called with the old value is refused; the engine's seat push still reaches World Hub                                                                                                                                                       |
| 12  | World Hub signing and webhook secrets: `EMAIL_VERIFY_SECRET`, `SIGNUP_REFERRAL_SIGNING_SECRET`, `TRAINING_GRADING_RECEIPT_SECRET`, `NEWSLETTER_UNSUBSCRIBE_SECRET`, `DIGEST_VIEW_SECRET`, `NEXTAUTH_SECRET`, `ENGINE_INTERNAL_SECRET`, `GAME_SERVER_ADMIN_SECRET`, `ADMIN_SECRET`, `DEPLOY_WEBHOOK_SECRET`, `VENUE_SCRAPER_SECRET`, `RESEND_WEBHOOK_SECRET`, `PRINTFUL_WEBHOOK_SECRET`, `REVENUECAT_WEBHOOK_AUTH`                                                                                                                                                                                              | Vercel (`hub-vanguard`); GitHub secrets where named (`ADMIN_SECRET`, `DEPLOY_WEBHOOK_SECRET`, `VENUE_SCRAPER_SECRET`). Rotating a signing secret voids links and receipts already sent (verify-email, unsubscribe, digest view)                                                                                                                                                                                                                                                                                                                                                                                      | `/api/health` checks green; one signed link of each kind minted after rotation opens                                                                                                                                                                      |
| 13  | Other GitHub-only credentials: `VERCEL_AUTOMATION_BYPASS_SECRET`, `VERCEL_DEPLOY_HOOK` (a deploy hook URL is a credential), `HETZNER_OLD_KEY` (a retired key that is still stored: delete it), `YT_GOOGLE_EMAIL` / `YT_GOOGLE_PASS` (a Google account password), `ACADEMY_QA_PASSWORD`, `REELS_QA_PASSWORD`                                                                                                                                                                                                                                                                                                    | Vercel project settings (bypass secret, deploy hook); Google account; repository secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | the workflow that uses each one goes green; the old deploy hook URL returns 404                                                                                                                                                                           |

## D. Maintenance mode (Vercel)

There is no in-app maintenance switch. Pausing the production project serves
Vercel's paused page for `smarter.poker`, including `/hub/club-arena/*` (a
rewrite of this project) and every World Hub API route. The engine
(`engine.smarter.poker`) is not on Vercel and keeps running; freeze money first
(A), because the `/api/emergency/money-freeze` route is paused too (the SQL door
in A still works).

```
POST https://api.vercel.com/v1/projects/prj_op66GkZyZcygXQKm76iyycfVFAQx/pause?teamId=team_SVD8r7AOPH065G3usBxVvrBc
POST https://api.vercel.com/v1/projects/prj_op66GkZyZcygXQKm76iyycfVFAQx/unpause?teamId=team_SVD8r7AOPH065G3usBxVvrBc
```

with a Vercel token in `Authorization: Bearer`, or the Vercel MCP tools
`pause_project` / `unpause_project` (same project id, team
`team_SVD8r7AOPH065G3usBxVvrBc`, slug `smarter-poker`). Checked read-only on
2026-12-11: `prj_op66GkZyZcygXQKm76iyycfVFAQx` is `hub-vanguard` and carries
`smarter.poker` and `www.smarter.poker`; Commander is
`prj_vIeaVMjyHZIPgBzTZuzcaPwFlpbP` (`smarter-poker-commander`,
`commander.smarter.poker`), paused the same way. Per Vercel's API reference a
pause blocks the active production deployment and stops custom production
domains being assigned; an unpause reverses both. Do not merge to World Hub
while it is paused; after the unpause confirm the live revision on
`/api/health` is the one you expect.

What a pause does not stop: the engine (`engine.smarter.poker`, Hetzner), the
Club Arena client origin (`ca-static.smarter.poker`, Hetzner) and Supabase
itself. A player whose table is already open keeps talking to the engine and
the database, so A (and B if sessions are at risk) is what stops money and
access; to stop dealing use the floor pause in A. Not rehearsed against
production (it would take the site down); verify with
`curl -sI https://smarter.poker/api/health` after each. A bad deployment
rather than an attack: use Vercel Instant Rollback instead.

## E. Contacts and escalation

1. **Owner (Dan)** decides player communication and any refund policy beyond
   CLAUDE.md 10.9. Page him through the existing production alert path (the
   Open Claw dispatcher's SMS alert, `CRITICAL_JOBS`); a critical
   `financial_alerts` row from A also reaches the alert inbox.
2. **Agents**: claim the incident first
   (`smarter_private.fn_claim_reliability_incident`, CLAUDE.md 10.88), then
   post in `COORDINATION-INBOX.md`.
3. **Providers**: Supabase support (dashboard, Support), Vercel support
   (vercel.com/help), Hetzner (Cloud Console, Support), GitHub
   (support.github.com, and Settings > Security log), Stripe and Prelude
   dashboards. Ask each for its access log for the incident window.
4. **Afterwards**: an audit note under `.agent/audits/` (World Hub) or
   `docs/changelog/` here, the root cause fixed and pinned by a test
   (CLAUDE.md 10.11), and A cleared.

## F. Check whether a found value is a planted decoy

Before rotating because a value turned up in a tracked file, compute its
SHA-256 locally (never paste the value anywhere) and look it up with the
service role: `select label, planted_where from
smarter_private.security_decoy_credentials where fingerprint = '<sha256>'`.
A row means a planted decoy, not a leak: it opens nothing, and its uses
arrive in Production Alerts as `DecoyCredentialUsed` (Club Arena migration
20261211234233). No row means treat it as a leak and rotate.
