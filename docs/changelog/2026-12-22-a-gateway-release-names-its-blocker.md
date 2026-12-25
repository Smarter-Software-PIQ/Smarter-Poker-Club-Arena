# A gateway release names its blocker, a gateway left behind is reported, and the laws run on current main

Issue #13928. Three separate gaps, one change. Law: `tests/a-gateway-release-names-its-blocker.law.test.ts`.

## 1. The activation refusal names the failed identity condition

**What was seen.** No private-record gateway release has reached production since 2026-11-18. `publish-club-arena` run 50942979629 (component `private-record-gateway`) failed in the host-owned activation helper with only "independent host identity is unqualified". The read-only inspector reported the host record as present, root-owned and private, but never read it, so nobody could tell which of the helper's four conditions failed.

**Cause.** `scripts/ci/private-record-gateway-activate.mjs` folded four different conditions on `/etc/club-arena/private-record-gateway-host.json` into one message: the engine id is a well-formed 64-hex value; the recorded origin id equals the hash of this machine's current `/etc/machine-id`; the engine id is not this machine; `independentHostVerified` is `true`. The most likely failure (issue #13928) is the second, after the origin's machine id changed, but the message could not say.

**How it got in.** The helper was written to refuse safely without printing identifiers, which is right; it did so by printing nothing at all. The inspector was written never to read record contents, so the one root-capable reader that runs from the repository could not help either.

**Fix.**
- `scripts/ci/private-record-gateway-host-identity.mjs` now holds the four conditions once (`gatewayHostIdentityConditions`, `gatewayHostIdentityFailures`, `assertGatewayHostIdentity`, `parseGatewayHostRecord`). The refusal reads, for example, `independent host identity is unqualified: originIsThisMachine (recorded origin machine id does not match this machine)`. Condition names only, never an identifier; a record that is not JSON is refused without echoing its bytes (Node's own JSON error quotes the text).
- The activation helper calls `assertGatewayHostIdentity`; the semantics of the four conditions are unchanged.
- The inspector (`scripts/ci/private-record-gateway-inspect.mjs`) now reads the record through its existing bounded, no-follow, root-owned fixed-file reader and reports `hostIdentity: { state, qualified, conditions, failed }` as booleans. Its privileges are unchanged: the `inspect-record-gateway-host` job already runs it as `sudo -n /usr/bin/node` through the `ci` account, which has unrestricted passwordless sudo on the origin (recorded in `infra/ca-origin/PRIVATE-RECORD-GATEWAY.md`), so it can already read a root 0600 file. An unreadable or malformed record is `unknown` and turns the inspection `partial`, never qualified.

**When it takes effect.**
- The inspector is sent from the repository on every `private-record-inspect` run (the job pipes the reviewed source over ssh), so the next dispatch of `publish-club-arena` with component `private-record-inspect` for a main containing this change reports which condition fails. The job already prints the full JSON.
- The activation helper does NOT update itself. It runs from the host copy at `/usr/local/lib/ca-private-record-gateway/` (entry `/usr/local/libexec/ca-private-record-gateway-activate`), and the only code that writes that copy is `scripts/ci/private-record-gateway-bootstrap.mjs`, which is first-install only: it refuses a host that already has `/etc/club-arena/private-record-gateway.env` or the libexec entry, an active gateway, or an existing publisher account. The publish workflow ships only the gateway artifact and calls the preinstalled helper. So the new refusal text reaches production only when someone with root on the origin re-installs the four reviewed files (`private-record-gateway-{activate,artifact,boot,host-identity}.mjs`, all four together, since the helper now imports the new exports) as part of the same explicit recovery that repairs the identity record.

## 2. A live gateway that falls behind main is reported

**What was seen.** The old gateway revision (`23a8c4dc1b9e...`) kept serving for five weeks while 13 gateway-source changes merged; nothing told anyone.

**Cause.** `production-integrity-audit.yml` asks whether the client and the engine are main. Nothing asked it of the separately published private-record gateway.

**Fix.** New read-only job `private_record_gateway_is_current` in `production-integrity-audit.yml`, script `scripts/ci/private-record-gateway-freshness.mjs`:
- reads `https://ca-static.smarter.poker/private-record/health`;
- derives the gateway source from the gateway build itself: the TypeScript program of `server/tsconfig.private-record-gateway.json` (its own file list, run with the TypeScript version the server lock pins) plus what `scripts/ci/build-private-record-gateway.sh` copies into the artifact (`server/package.json`, `server/package-lock.json`) and the two tsconfigs. Measured today: 20 files;
- counts a commit on main only for a gateway file whose bytes still differ between the live revision and main (the live revision need not be on main: `23a8c4dc` is not);
- exit 0 CURRENT, 1 BEHIND (a change has waited more than 48 hours), 3 UNKNOWN (health unreadable or not the gateway, no revision, or a revision this checkout does not know). UNKNOWN is a red job with its own message and never touches the issue;
- keeps ONE issue labelled `private-record-gateway-behind`, created or edited on BEHIND and closed on CURRENT. It never publishes, dispatches or retries.

Run against production today: BEHIND, 13 changes, oldest 1,242 hours.

## 3. The laws run on the merge with current main

**What was seen.** #13875 merged green at 13:13 Chicago on 2026-12-21 after #13899 had put a new law on main at noon; main went red for every pull request until #13917.

**Cause.** No required check is evaluated against the main a pull request merges into. Ruleset 21163380 (`main protection`) has `strict_required_status_checks_policy: false` (no "branch must be up to date"), and has no `merge_queue` rule: the merge queue `ci.yml` was prepared for on 2026-11-11 was never switched on. `ci.yml` checks run once per push to the pull request; their verdict is never re-read when main moves.

**How it got in.** The 2026-11-11 merge-queue preparation left its last step ("prove on a test-scoped ruleset ... then enable `merge_queue`") undone, and three required checks (`Window migrations install against production's schema`, `Production's DDL guards pass before merge`, `Ordinary migrations apply, probe and prove on production's schema` in `window-migrations-install-before-merge.yml`, and `Migration merge window`) still have no `merge_group` path, so switching the queue on today would stall every pull request. The horse preflight added a local version of this check in #13917; it covers horse options only and runs only where an agent runs it.

**Fix.** `.github/workflows/laws-on-current-main.yml` and `scripts/ci/laws-on-current-main.mjs` keep one commit status, `Laws pass on the merge with current main`, on every open pull request's head:
- a pull request event (or `gh workflow run laws-on-current-main.yml -f pr=<n>`) fetches the CURRENT main tip, merges the head into it (a conflict is a failure), runs every law file either side added or changed since their merge base (root `tests/**` with the root vitest, `server/src/**` with the server vitest), then reads main again: success names the main it verified, and if main gained or changed a law meanwhile it posts pending instead;
- a push to main that adds or changes a law sets every open, ready, same-repository pull request's status back to pending. A push that changes no law leaves every verdict standing. Each push has its own concurrency group, so no push's laws are dropped.

For #13875's head this selects the #13899 law (`tests/a-live-table-is-reproducible-from-the-repo.law.test.ts`).

**Settings change this needs to block a merge (not made here).** Add the status `Laws pass on the merge with current main` (any source) to the required status checks of ruleset 21163380 (`main protection`), keeping `strict_required_status_checks_policy: false`. Until then it reports but blocks nothing.

**What it does not cover.** A merge in the seconds-to-minutes between a law landing on main and the push job running (queue time) still passes; a non-law change on main that breaks an existing law is not re-run. The complete fix is the merge queue: add `merge_group` handling to the three `window-migrations-install-before-merge.yml` checks and `migration-merge-window.yml`, prove it on a test ruleset as the 2026-11-11 changelog says, then enable `merge_queue` on ruleset 21163380.
