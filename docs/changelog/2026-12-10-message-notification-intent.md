# A message commits its notification intent

## Scope and current state

This is the database contribution for the message-notification durability gap
found while investigating the December 10 notification report. The observed
latest phone message had a provider acceptance and a following mobile receipt;
the owner confirmed that messages were present in Notification Center but quiet.
This database change repairs a separately reproduced commit gap. It does not
claim to control iOS sound or banner presentation.

Source is prepared and locally qualified. Protected merge, sanctioned migration
installation, exact production readback and the dependent World Hub publication
remain separate delivery steps. The parent notification task owns those steps;
this contribution made no production writes and sent no messages.

Owned branch: fix/message-notification-intents-20261210.
Inspected base: 767b853669a2fba13a3f40c53f38ff5c8c88216c.
The separately prepared signup migration is unchanged.

Publication lane: message-notifications. Its ownership-map entry covers the
exact migration, native proof and fixtures, workflow, readback, this checkpoint,
and the two public RPC names. The map was based on protected main
f33e8287391a6e74d3326365fa34326e1c787f42, blob
d20341bcced5a9171e89448aa63c6c356fac599c. The ownership workflow now checks out
docs/changelog so its real source-document validation can read this checkpoint.
All 15 maintained ownership tests pass; path/function ownership and source
visibility were checked against the workflow's actual sparse selection.

## Cause and owning repair

The original six-argument fn_send_message_once commits a social_messages row
and its sender/request receipt. The World Hub route then called notification
fanout only when replayed was false. A process interruption or swallowed
notification/outbox failure after that commit could leave a permanently silent
message: retry returned the committed message and deliberately skipped fanout.

The required seven-argument overload executes the unchanged six-argument owner
inside the same database transaction, then persists each eligible recipient's
notification, canonical pending push and their stable IDs before returning
success. No financial behavior is added. The existing inline push delivery and
dispatcher still perform consent, preference and provider work after commit.

The nullable messenger_send_requests.notification_ids column distinguishes
legacy receipts (NULL), intentional no-notify events (empty array), and newly
committed canonical intents. Stable notification/outbox IDs derive from the
message and recipient. Original request retries return those recorded IDs and
never recreate delivery history after ordinary retention.

fn_claim_message_push(sender,request) derives its only eligible outbox IDs from
that exact receipt. It competes with the existing batch claimant using row locks
and SKIP LOCKED, increments the same attempt counter and returns the exact
claimed_at lease. The dependent API must fence every completion or release by
id, processing status and that unchanged timestamp.

## Exact interface

| Contract | Behavior |
| --- | --- |
| Seven-argument send | Requires conversation, sender, request, content, type, metadata and safe notification preview; no defaults; service only |
| Existing six-argument send | Original body and permissions remain unchanged for the prior deployed API |
| Result | Existing success, message_id, conversation_id and replayed; adds notifications_committed boolean and push_outbox_ids UUID array |
| Legacy replay | notifications_committed=false and empty IDs; never backfills historical messages |
| New replay | Same recorded IDs, including after later content edits, deletion or delivery-history pruning |
| Call receipt / no recipient | Committed true with empty IDs |
| Claim | fn_claim_message_push(uuid,uuid) returns real push_outbox rows, including exact claimed_at |
| Delivery bounds | Pending, fewer than five attempts, due, created within one hour |
| Identity | Notice ID equals outbox ID and related_entity_id; new_message event; existing msg-conversation tag |
| Permission | Both new functions service only; receipt table remains RLS-protected and unavailable to browser roles |

The existing API's authorizeMessengerConversation remains authoritative for
active club/private workspace access. Real database message visibility also
requires participation, excludes deleted messages and respects private invoice
delivery. Neither browser-supplied recipients nor sender display names are
accepted by this new RPC.

## Verification and regression protection

The native script scripts/ci/test-message-notification-intent.py passed 109
checks against an isolated PostgreSQL using captured actual production function
bodies, notification/push schemas, their real mirror and guards, and the unchanged
money DDL guard with all 25 protected balance column names.

The suite reproduces the old missing-intent result and proves the new atomic
send, immutable request identity, sender/request conflicts, group fanout, actual
mirror suppression, intentional silence, visibility and removal/block refusal.
Raised failures and silent BEFORE-trigger suppression at message, request,
notification, outbox and delivery-receipt persistence all roll back the entire
send; an explicit original retry commits exactly one intent.

Native races cover concurrent identical sends and both orderings of the
receipt-bound claimant versus the existing global batch. Tests preserve the
five-attempt and one-hour limits, prove exact microsecond timestamp roundtrips
and reject stale claimant completion after a later lease.

Production's actual next_attempt_at CHECK permits deferral only on accounting
events. Tests retain that real constraint and prove that ordinary message rows
are immediately due; they do not fabricate an invalid delayed-message state.

Read-only production metadata found a largest human group of 68 participants.
The local representative send committed all 67 recipient intents in 0.026
seconds including psql, under the same eight-second statement timeout. This is
a local acceptance measurement, not a production latency guarantee. The real
send receipt table had 915 rows, the oldest from October 21; its only observed
database function reference was the original send RPC, with no table triggers
or direct cron references that delete those receipts.

The required accounting_postgres shard in ci.yml runs this native proof for
every migration and relevant harness, fixture, readback or workflow change. A tested future-writer
guard refuses later function, delivery-table/trigger/index, event-producer,
receipt-retention or permission changes until their source and dependencies
join the executable migration chain. Ten hostile writer forms and two
unrelated/comment controls qualify that enforcement.

Applicable maintained static scans reported no missing probes, banned dashes,
cost/budget violations, hot-row locks, breaking N-1 DDL, definer authorization
gaps, anonymous reads/writes or unrevoked clones. The new array CHECK is added
NOT VALID then validated, with the existing short lock and statement budgets.

## Second-pass verifier and hosted-startup correction

The independent second pass found that the readback initially accepted any
validated CHECK with the expected name. It now also requires the exact
PostgreSQL 17 catalog definition. The native proof locally replaces that rule
with a same-name validated CHECK(true), requires receipt_contract=false, then
restores the original rule and requires true. This proof runs in the ordinary
full CI invocation. An explicit --readback-only selector permits focused local
verification; unknown selectors fail before PostgreSQL starts. The focused
run passed all 10 checks without repeating the unrelated delivery/race suite.

The first hosted native run failed before any database behavior was tested:
its task-owned workspace made the Unix socket pathname exceed Linux's
107-byte limit. The failure was reproduced with PostgreSQL 17.12 at a 122-byte
local pathname. The harness now detects that limit before startup and selects
its existing isolated localhost connection with a kernel-assigned port. It
never falls back to a caller database. Startup errors now include the owning
server log before private-cluster cleanup. The same long-path environment,
without a PGHOST override, passed the focused qualification. Logs are retained
as message-unix-startup-reproduced.log and message-readback-exact-negative.log
in the parent task's notification evidence. The migration bytes are unchanged.

## Required native CI enforcement

The active ruleset requires Server Engine (typecheck + tests), but did not
require the new standalone message workflow. The ordinary full native command
now runs once on accounting_postgres shard 8 after its existing PostgreSQL 17
setup, with the same fifteen-minute bound. The unchanged required aggregate
reads that matrix result and refuses a native failure. The duplicate standalone
workflow is removed. Existing suites, matrix membership, job admission and the
aggregate remain unchanged.

The maintained dependency reader derives six additional literal inputs: all
four message fixtures, the maintained readback and the owning migration. Its
generated manifest preserves all 2,443 prior entries. The harness is admitted
directly from its actual workflow command; future migration files already
admit required server qualification. The new focused source test checks these
actual inputs, setup ordering, the single native invocation and the required
aggregate connection.

All three wiring checks pass. Against exact pre-correction workflow and
manifest bytes, all three fail. An executable refusal at the native-command
boundary exits 41; the unchanged aggregate rejects failure, cancellation,
missing results and unexplained skips, and accepts success. These checks are
separate from the retained native database proof and do not repeat it. Full
generated-manifest comparison on the complete repository and required hosted
checks remain final-candidate provider qualification.

## Qualification identity and rollout

Migration:
supabase/migrations/20261210202312_messenger_send_commits_notification_intent.sql

SHA256:
2e07291a6a63e4e422b639bf70b06d8244020613028c44f6df1781d136c20ec4

| Installed function | Expected prosrc MD5 |
| --- | --- |
| Existing six-argument fn_send_message_once | 3fead43f34dafb1e57c6fac07811bb10 |
| New seven-argument fn_send_message_once | 6d26e1ac7e442581c2fe16cf9155f3b8 |
| fn_claim_message_push | ca11cd7b8ce45fec28af3ed7faca0334 |

1. Submit and merge this contribution through the protected CA route.
2. Install only its exact qualified migration through Apply Merged Migration.
3. Run scripts/ops/verify-message-notification-intent.sql read-only. Require
   recorded history, all three exact bodies, original/default argument counts,
   exact configuration, service-only ACLs and the nullable validated receipt
   contract. The native suite executes this same readback.
4. Only after successful production readback, publish the dependent World Hub
   change that supplies preview to the seven-argument call and claims its
   existing row for inline delivery. There is no six-argument fallback.
5. Verify the deployed Hub revision and the next authentic message's committed
   receipt, notification and push state without exposing message bodies or
   subscription endpoints. Provider acceptance and device presentation remain
   distinct evidence.

No migration-time message backfill, new worker, timer or repair loop is added.
An accepted provider delivery followed by a crash before its database completion
still has the existing at-least-once uncertainty. Durable database intent and
lease fencing cannot promise that an external provider will never deliver twice.

Policy 2.9 portable owner, operating, hardening and reference sources, repository
AGENTS and publishing instructions were read for this contribution. No extra
approval or engine deployment is introduced.
