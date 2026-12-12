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

**Limit, stated plainly.** The guard lets the **service role** through (that is
how the engine settles hands in flight during a scheduled break). So the engine,
and anyone holding the service-role key, can still write. If the key may be
leaked, do C1 immediately after A. To stop the engine dealing as well, use the
existing operator floor control (engine `POST /admin/platform-control`,
`{ domain: "floor", action: "pause" }`, audited through
`fn_ca_engine_operator_command`; the Club Arena operator console sends it), or
let the next scheduled cutover's drain park the tables.

**Run it (any one of these; all are idempotent and owner-only):**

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
   "outcome unknown": read the status, then retry.

**Clear it** when the cause is closed (same two doors):
`SELECT public.fn_ca_emergency_money_freeze_clear('<why it is safe now>');`
or `POST ... { "action": "clear", "reason": "..." }`. Check
`SELECT public.fn_platform_frozen();` is false.

**Rehearsed:** `PG_BIN=/usr/lib/postgresql/16/bin bash tests/sql/emergency-money-freeze-2026-12-11/run.sh`
loads production's own `fn_platform_frozen`, `fn_refuse_while_frozen` and
`fn_freeze_bypass_active` (md5-checked against production) and proves owner,
admin, player, anon, service role, a definer money door, a direct write, the
second install and clear. Law: `tests/an-owner-can-freeze-every-money-door-on-demand.law.test.ts`.

## B. Sign every user out

```sql
DELETE FROM auth.sessions;   -- cascades auth.refresh_tokens and auth.mfa_amr_claims
INSERT INTO public.ca_player_session_revocations (user_id)
  SELECT id FROM public.profiles ON CONFLICT DO NOTHING;   -- tokens minted without a session_id
UPDATE public.user_mfa_factors SET proof_epoch = COALESCE(proof_epoch, 0) + 1;  -- voids admin second-factor cookies
```

Run as the project owner (SQL editor / psql), not through PostgREST. Effect:
no refresh token survives, so no session can be renewed; every money and role
door that asks `fn_caller_session_is_live()` (82+ doors since 2026-12-10) and
the engine's socket and HTTP doors (`fn_ca_player_session_live`) refuse the old
access tokens at once; the World Hub admin routes refuse old second-factor
cookies. **Plain PostgREST reads keep honouring an access token until it
expires** (`jwt_exp` is about 7 days, `docs/changelog/2026-12-10-security-sessions.md`);
to cut those too, rotate the JWT signing key (C1). Club Commander's derived
`x-staff-session` (24 h) dies with its platform session; to void it at once
rotate `COMMANDER_STAFF_SESSION_SECRET`
(Commander `docs/runbooks/staff-session-secret-rotation.md`). The engine and
workers use the service role and are not signed out. Horse accounts are signed
out like everyone else; the engine seats and drives them with the service role.
**Rehearsed** in the same `run.sh` (section "signout").

## C. Rotate keys (names and places only; values never leave the stores)

Order is blast radius. After each: update every place listed, redeploy the
consumer, verify, and update the owner Mac's `.env`, `.env.local`, `.env.test`
and `.env.vercel.prod` copies (Dan's 2026-11-17 rule: `.env` is authoritative).

| #   | Secret                                                                                                                                                                                                                                                | Where it is used                                                                                                                                                                                                                                                                                           | Verify                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Supabase JWT signing key / `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, anon key                                                                                                                                                               | Supabase dashboard (JWT keys / API keys); Vercel envs of `hub-vanguard` and `smarter-poker-commander`; GitHub secrets (World Hub, Club Arena); engine-01 and Backup host env (redeploy through `auto-deploy-hetzner.yml`); workers host env; Open Claw VM; Club Arena client build (`VITE_` anon key only) | `GET https://engine.smarter.poker/health`; World Hub and Commander sign-in; the login-bridge probe. Rotating the JWT secret signs everyone out and breaks the hub-to-Commander probe ticket until both Vercel projects hold the new `SUPABASE_JWT_SECRET` |
| 2   | Database password (`DATABASE_URL`, `SUPABASE_DB_PASSWORD`, `PRIVATE_RECORD_GATEWAY_DB_PASSWORD`)                                                                                                                                                      | Supabase dashboard; Club Arena GitHub secrets; engine host and private record gateway env                                                                                                                                                                                                                  | `apply-merged-migration.yml` read-only run; engine `/health`                                                                                                                                                                                              |
| 3   | `CRON_SECRET`                                                                                                                                                                                                                                         | Vercel (`hub-vanguard`); Open Claw dispatcher VM (`scripts/deploy-openclaw.sh`); workers host; World Hub GitHub secret                                                                                                                                                                                     | the next Open Claw tick returns 200 (`cron_execution_log`), not 401                                                                                                                                                                                       |
| 4   | `INTERNAL_API_KEY`                                                                                                                                                                                                                                    | engine host env; Club Arena GitHub secret; callers that post to engine channel routes                                                                                                                                                                                                                      | a channel broadcast returns 200                                                                                                                                                                                                                           |
| 5   | `MFA_SESSION_SECRET` (falls back to `SUPABASE_JWT_SECRET`)                                                                                                                                                                                            | Vercel (`hub-vanguard`)                                                                                                                                                                                                                                                                                    | then B's `proof_epoch` raise; an admin write asks for the second factor again                                                                                                                                                                             |
| 6   | `COMMANDER_STAFF_SESSION_SECRET`                                                                                                                                                                                                                      | Vercel (`smarter-poker-commander`)                                                                                                                                                                                                                                                                         | Commander runbook above                                                                                                                                                                                                                                   |
| 7   | GitHub: `GH_PAT`, `GH_ADMIN_PAT`, `VERCEL_UNIQUENESS_PAT`, `AUTOPILOT_APP_PRIVATE_KEY` (GitHub App key), `MONEY_TRIGGER_REPORTER_PRIVATE_KEY`, `NPM_AUTH_TOKEN`, `VERCEL_TOKEN`, `CAPGO_TOKEN`; the Mac `gh` login                                    | GitHub settings (tokens, App keys); repository secrets of the four repos; Vercel account tokens                                                                                                                                                                                                            | a workflow that uses each one goes green                                                                                                                                                                                                                  |
| 8   | SSH keys: `HETZNER_SSH_PRIVATE_KEY`, `CA_ORIGIN_SSH_KEY`, `CA_RECORD_GATEWAY_SSH_KEY`, `WORKERS_SSH_PRIVATE_KEY`, `OPENCLAW_SSH_PRIVATE_KEY`, `YT_WORKER_SSH_PRIVATE_KEY`, `DEPLOY_MONITOR_WORKERS_SSH_KEY`; the Mac's `ca-engine` / `ca-backup` keys | each host's `authorized_keys` (add new, deploy, remove old); repository secrets; Mac `~/.ssh/config`                                                                                                                                                                                                       | one read-only workflow per host; never retry a refused SSH (fail2ban, CLAUDE.md 1.2.5)                                                                                                                                                                    |
| 9   | Provider keys: Stripe (`STRIPE_WEBHOOK_SECRET`, API keys), `KYC_WEBHOOK_SECRET`, Prelude (SMS verification), `OPENAI_API_KEY`, `YOUTUBE_DATA_API_KEY`, RevenueCat, `HORSE_PHASE14_QUALIFICATION_SIGNING_KEY`                                          | provider dashboards; Vercel envs; GitHub secrets                                                                                                                                                                                                                                                           | a webhook delivery succeeds; a verification SMS arrives                                                                                                                                                                                                   |
| 10  | Probe and QA identities (`PROBE_*`, `TEST_USER_*`, `SP_EMAIL`/`SP_PASS`, `*_QA_PASSWORD`)                                                                                                                                                             | Supabase Auth (reset password); Vercel and GitHub secrets                                                                                                                                                                                                                                                  | the login-bridge probe is 200                                                                                                                                                                                                                             |

## D. Maintenance mode (Vercel)

There is no in-app maintenance switch. Pausing the production project serves
Vercel's paused page for `smarter.poker`, including `/hub/club-arena/*` (a
rewrite of this project) and every World Hub API route. The engine
(`engine.smarter.poker`) is not on Vercel and keeps running; freeze money first
(A), because the `/api/emergency/money-freeze` route is paused too (the SQL door
in A still works).

```
POST https://api.vercel.com/v1/projects/prj_op66GkZyZcygXQKm76iyycfVFAQx/pause?teamId=<team id>
POST https://api.vercel.com/v1/projects/prj_op66GkZyZcygXQKm76iyycfVFAQx/unpause?teamId=<team id>
```

with a Vercel token in `Authorization: Bearer`, or the Vercel MCP tools
`pause_project` / `unpause_project`. Commander is project
`smarter-poker-commander`. Not rehearsed against production (it would take the
site down); verify with `curl -sI https://smarter.poker/api/health` after each.
A bad deployment rather than an attack: use Vercel Instant Rollback instead.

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
