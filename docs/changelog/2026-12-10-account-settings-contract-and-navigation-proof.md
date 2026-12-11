# Account settings contract and navigation proof

## Status and finite scope

The December 10 satellite release's broad browser verification exposed two
separate defects: the installed settings RPC rejected the current color-blind
deck preference, and the favorites proof could read a response from the document
being discarded by a reload. Both have source repairs and local negative
controls. Protected integration, installation of the new settings migration and
the existing hosted production browser proof remain separate acceptance steps.
This entry does not declare those steps complete.

The owned branch is `fix/account-settings-colorblind-20261210`. Its worktree is
`account-settings-worktree`, initially based on protected
`06be339ac0a013af214e0afcd3d7d2c54a97fc9b` and fast-forwarded to protected
`767b853669a2fba13a3f40c53f38ff5c8c88216c` before final local checks. The preceding
critical-incident PR #13099 is independently merged; this change preserves it.
There is no engine replacement, new business schedule, release retry mechanism,
threshold change or production data correction in this source repair.

The DB lane owns the guarded migration, native proof, existing Phase1 harness
wiring, CI input classification, generated census and this entry. The browser
lane owns the production lobby spec, `preferenceSaveProof.ts`, its new focused
regression and the existing lobby source-contract test. The root task owns
publication, installation and hosted verification.

## Evidence that distinguishes the failures

The successful owning release is [Actions run 48581366423](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48581366423).
The separate broad [post-deploy run 48588123193](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48588123193)
failed in [browser job 149300959673](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48588123193/job/149300959673).
Its pre/post identity reads both selected client
`53fb1a343407a37c704ffad0a38e6cdb05445e7f`. It was not superseded during the proof.

The raw [browser artifact 16440725816](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/48588123193/artifacts/16440725816)
has SHA256 `320e765b65844d2fa227645064fae2b5b03cd53a3ca4a3eb7280673f4dff25ff`.
The relevant retained entries are:

- `test-results/sweep/production-mobile-lobby-ch-e55af-s-across-sorting-and-reload-chromium/trace.zip`.
- `test-results/sweep/production-mobile-lobby-ch-cc410-I-logout-and-a-fresh-device-chromium/trace.zip`.
- `test-results/sweep/production-mobile-lobby-ch-cc410-I-logout-and-a-fresh-device-webkit-footer/trace.zip`.

All three failures occur in `tests/e2e/production-mobile-lobby-chrome.spec.ts`.
In the deployed source, the cross-device test begins at line 1991 and waits for
the settings save at line 2024. Chromium successfully saved `soundEnabled=false`
at 18:24:44.280 UTC and `fourColorDeck=false` at 18:24:44.959 UTC, then received
HTTP 400 / SQLSTATE `22023` for `colorBlindDeck=true` at 18:24:45.727 UTC.
WebKit received the same rejection at 18:38:29.251 UTC after its earlier saves
succeeded. The response was `Settings patch contains an unsupported key`.
The UI retained its pending-sync/error state, which the proof correctly refused.

The favorites journey begins at deployed line 1219; its old reload waiter is at
line 1671. The trace proves successful add and remove receipts. The automatic
read after the remove started at 18:24:12.498 UTC in the old document, then its
body became unavailable during reload. The async response predicate attempted
to decode it and Chromium returned `Network.getResponseBody: No resource with
given identifier found`. This observation does not establish a favorites
persistence failure.

## Why the settings contract broke and its source repair

[PR #12748](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/pull/12748)
merged at 2026-12-06 05:29:47 UTC, merge commit
`3b8cb8db9672582133efdd68c450277a0c60c939`. It added `colorBlindDeck` to the
maintained `UserSettings` interface, defaults, validation, page and table
consumers. Its 24 changed files did not include the required SQL contract
change. Existing client tests could pass against mocked RPC responses, while
the native historical Phase1 fixture did not derive the current client key set.

A bounded production read at 18:57:51.715881 UTC captured
`public.fn_patch_account_settings(uuid,uuid,jsonb,text)` with definition MD5
`f3fbebe60b38957c9505f348dd8b5e2c`. A second read at 19:12:50.854340 UTC
confirmed that exact definition, OID `108293320`, owner `postgres`,
`SECURITY DEFINER`, `search_path=public, pg_temp`, and ACL
`{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`.
No installed function body contained the old MD5, so no dependent authority
stamp or stale-pin exception is needed.

The 17-key audit found exactly one missing current key, `colorBlindDeck`. The
remaining current keys already agreed: `soundEnabled`, `soundVolume`, `theme`,
`cardBack`, `fourColorDeck`, `animationSpeed`, `showPotOdds`, `showTicker`,
`confirmAllIn`, `autoMuckWinners`, `tournamentReminders`, `clubActivity`,
`handWonNotifications`, `achievementNotifications`, `friendAlerts` and
`settlementAlerts`. The obsolete `shareAnalytics` entry in an old browser mapping
is not a current `UserSettings` member or a second missing current SQL key.

The reserved migration
`supabase/migrations/20261210190356_account_settings_accept_color_blind_deck.sql`
adds the real key to both existing validation lists. It accepts only the exact
observed predecessor, replaces each exact fragment once, verifies postimage
`25541dcd6e968719400693537a309f93`, and compares the complete `pg_proc` metadata
other than the function body. It preserves OID, owner, ACL, security mode,
search path, mutation receipts, owner binding, atomic merges and the installed
`55P03` refusal. It changes no profile rows. All DDL is in one short transaction
with 1-second lock, 5-second statement and 8-second transaction limits.

## Native regression and future contract enforcement

`scripts/ci/test-account-settings-contract.mjs` loads the captured predecessor
from `tests/fixtures/account-settings-contract/preimage.sql` into a disposable
PostgreSQL 17 cluster and executes the exact candidate SQL. The fixture creates
only isolated identities and production-shaped settings/receipt dependencies.
The proof parses the maintained `src/lib/settingsBridge.ts` interface with the
TypeScript parser, generates a valid patch for every current key and invalid
type cases for every current key, and invokes the actual RPC. It does not use a
second hand-maintained list of 17 keys.

The proof is invoked by the existing
`scripts/ci/test-phase1-customization-postgres.py` accounting shard. That parent
creates a dedicated test database inside its already-owned cluster and passes
its port, socket and data-directory identity. The child verifies the actual
local server, PostgreSQL version, database and data directory before fixture
DDL. It starts no second daemon in this mode, so the parent's existing cleanup
also owns a child timeout. A separate actual native lifecycle proof ran all 41
cases in this mode, confirmed the child left the parent server alive and
confirmed the parent stopped its sole daemon. The existing
CI classifier now includes the native driver and the maintained client interface.
The accounting census previously ignored `src/` literals; adding that supported
prefix adds only this actual client interface to the generated census.
`tests/unit/phase1CustomizationPostgresCi.test.ts` verifies execution wiring,
input retention and routing. A client-only key addition therefore runs the
database contract proof even without a migration beside it.

Local actual PostgreSQL 17.12 / Node 22.24.0 qualification passed 41 cases:
the real pre-repair rejection; true, false and mixed deck settings; all current
keys and types; missing session, wrong owner and anonymous access; missing-profile
rollback; duplicate/replayed/colliding mutation IDs; one committed write under
concurrent identical requests; merged concurrent disjoint updates; unchanged
OID/ACL/configuration; whole-migration rollback; stale-predecessor refusal;
installed `55P03` semantics; and the maintained applier's rejection of a stale
dependent authority stamp. The local executor used its own loopback port because
its Unix sockets are unavailable; hosted CI retains private Unix sockets.

A separate disposable source copy added `futureSettingsContractGuard: boolean`
only to the current interface. The same native proof then exited 1 with the
actual RPC's `22023` unsupported-key rejection. This is the original omission
reproduced as a future-change negative control. Candidate source was unchanged.

At 19:23 UTC the evidence files in the owned `account-settings-tmp` directory are:

| Evidence                         | SHA256                                                             |
| -------------------------------- | ------------------------------------------------------------------ |
| `native-proof-node22.json`       | `dffaade8075539552f95b58fb403b21e89b5b9a9e3a8cfcb8dab9b5c240e97c3` |
| `added-client-key-negative.json` | `998e1b9e588b5f0e9bc2a50527ea1a27161fe90ee4745d36c00611df444d56be` |
| `parent-owned-native-proof.json` | `736e7ccb2949c9d1d38817abe3453eb5d278a71a78b838834a6764784d8c632d` |

The three focused CI-routing/source-contract files passed 57 tests. The generated
accounting census check, Python runner parse and `git diff --check` passed.
Node 22.24.0 is the available local 22.x binary; it is not claimed to be the
identical 22.23.5 patch version observed in the preceding hosted run. The complete
existing Python Phase1 native suite and fresh production-schema rehearsal are
still required through the owning qualification route; this executor has no
`psql`, and the new driver deliberately uses the real PostgreSQL wire client.

## Favorites proof repair and similarly affected readers

The maintained navigation observer in
`tests/e2e/support/preferenceSaveProof.ts` selects a request only after its
main-frame document request commits. It checks that generation again after body
decoding and after the navigation callback finishes, retains a selected
fresh-request error or page-close error through final return, and cleans up all listeners
and its timer. It retains the existing 30-second budget and success assertions.
All five favorites reads and both similarly exposed notification readbacks now
use it. Every favorites reload still verifies the owner. Save acknowledgements
remain awaited before navigation. The separate account-settings fresh-device
proof already reads through its fresh authenticated client.

`tests/unit/preferenceNavigationRead.test.ts` adds 17 focused cases. Together
with the existing lobby proof tests, 59 tests passed. The existing
`lobbyUiProof.test.ts` now requires the production journey's new observer and
rejects its old unscoped favorites waiter, so an unused helper cannot satisfy
the regression. The strict helper/regression typecheck and the root typecheck
using the existing CI's 4096 MB heap setting both passed.

At 19:21:22.832 UTC, real local Chromium 158.0.8127.0 reproduced the original
async predicate's exact `Network.getResponseBody` failure. The repaired helper
then selected the fresh document's `active=false` response while the stale body
remained unreadable; an actual fresh HTTP 503 still failed. An independent
guard-removal control failed both the stale-error and stale-success cases.
The two final-callback regressions also failed before the new generation and
page-close retention checks, then passed with those checks.
Receipts are retained in `tmp-favorites-observer/browser-observer-receipt.json`,
`browser-proof-result.json` and `negative-control-manifest.json`. These are local
browser/HTTP fixtures, not a production browser pass.

## Completion boundary and reading receipt

The root task must complete ordinary source review/hooks and required checks,
protected merge, exact migration installation/readback, and the existing
post-deploy browser verification. Confirm the settings function postimage and
preserved authority, then prove settings survive the UI logout/fresh-device
journeys and favorites survive each reload with the actual selected client
identity. No child dispatched, retried or changed a release, wrote production
settings, or marked an incident resolved for this follow-up.

The DB lane freshly read root `AGENTS.md`, `AGENT-PLAYBOOK.md`, all of `CLAUDE.md`,
the four portable policies and applicable source instructions. Direct policy
reader receipt: 2026-12-10T19:10:09.719Z, version 2.9, manifest SHA256
`dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`.
The policy bytes are unchanged by protected 767b. The browser lane independently
recorded the same manifest at 19:01:22.519 UTC and freshly reread it at
19:18:06.398 UTC. The Mac's canonical files are
unavailable from this cloud executor; portable repository policies apply here.
