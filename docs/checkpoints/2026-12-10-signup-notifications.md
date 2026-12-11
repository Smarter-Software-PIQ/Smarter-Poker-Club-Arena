# Signup And Club Join Notifications

## Assignment And Scope

On December 10, 2026, the owner reported missing new player signup notifications
and requested a source fix, root cause analysis, verified wiring, and regression
protection. This work preserves the December 2 instruction to send one inviter
notice when the player joins or requests to join Kings Club. It does not restore
the retired signup and phone verification notices.

Owned branch: `fix/signup-notification-delivery-20261210`.
Base: `767b853669a2fba13a3f40c53f38ff5c8c88216c`.
Lane: `signup-notifications`.
Component: database functions, isolated database tests, existing CI coverage.
There is no engine runtime change or new scheduled repair service.

## Observed Cause

World Hub [#3612](https://github.com/Smarter-Poker/Smarter-Poker-World-Hub/pull/3612)
merged at 07:15:35 America/Chicago on December 3. The new signup flow joins Kings
Club through `fn_join_club_atomic` without passing a referral code. Membership
creation therefore bypassed the invite redemption branch that sent the notice.
The existing membership then suppressed the browser's pending-invite redirect.

The last KingFish joined notice was December 3 at 06:09:17 America/Chicago.
Read-only production reconciliation on December 10 identified twelve subsequent
KingFish-attributed human joins and zero matching joined notices. Both owner push
subscriptions remain active, and device delivery receipts for other supported
event types were present that day. Joined notices are outside the existing
device-receipt allowlist.

The December 7 placement repair handles recorded invites during no-code joins.
Its companion [#12886](https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/pull/12886)
corrected historical attribution labels without sending notifications. Redemption
used that label as a notification deduplication flag. An attribution marked
`joined` consequently suppressed a notice even when no notice had ever existed.

There were two additional directly connected loss paths. Both cached-result
returns in the join RPC skipped notification work, and the original notifier
caught insertion exceptions without retaining a durable failure record. The
generic push mirror could also drop the push intent at its queue cap.

## Maintained Repair

Migration `20261210191912_club_invite_join_notification_receipts.sql` owns the
repair. A private event receipt separates actual membership from notification
and push persistence. The canonical helper derives its recipient from recorded
invitation/referral evidence and never changes membership, admission, upline,
chip balances, or awards. Existing notifications and sent outbox rows are adopted
without replay. Repeated calls use the same original event identity.

The helper retains a failed receipt when notification or outbox insertion fails.
It reports through the existing operational alert intake. Original join/claim
requests can retry their own pending notification without repeating financial or
admission work. No cron, watcher, or second delivery service is introduced.

## Verification And Delivery Status

The current local candidate passed 161 native PostgreSQL checks and 63 related
source-law assertions. Hosted CI exposed integration defects, corrected below.
The current correction still requires protected CI, merge, installation, live
notification/outbox recovery, and provider acceptance verification. The current device receipt
service does not instrument `club_invite_joined`; provider acceptance will not
be reported as proof of device display. A source change is not a claim of
production restoration.

The native PostgreSQL test exercises the actual notification and push schema,
mirror, recipient guards, and composed join functions. It covers the historical
failure before the fix, both claim/join orders, duplicate and concurrent calls,
pending memberships, blocked referrals, delivery insertion failures, and recovery
without changes to membership or money. Existing CI is widened to future migration
inputs, and unreviewed later writers fail explicitly.

- The final native PostgreSQL 17.12 run passed all 161 checks. It exercises
  historical recovery, retention, original-alert resolution, receipt transition
  suppression, and the final ACL/probe changes. Ten additional future-writer
  guard scenarios passed.
- Eight directly related source-law files passed all 63 assertions. Local inputs
  contain the relevant 15 migrations; complete-corpus checks remain the hosted
  CI responsibility on the full checkout.
- Maintained static readers reported no banned dash, install-budget, hot-row
  lock, breaking DDL, definer authorization, anonymous exposure, clone, or missing
  function-probe findings on the final migration.
- Two independent definition comparisons plus the root review confirmed that the
  seven existing admission, placement, reward, and financial implementations have
  only the intended notification changes.

### Required Native CI Enforcement

The second enforcement review found that the standalone referral workflow was
not a required check in the active ruleset. A passing optional workflow did not
prevent a later failing native proof from merging. The unchanged 161-check
native harness now runs once on accounting_postgres shard 8 in ci.yml, after
the existing PostgreSQL 17 setup. Its failure reaches the unchanged required
Server Engine (typecheck + tests) aggregate. The duplicate standalone workflow
is removed; no other runtime suite, classification boundary, or aggregate is
weakened.

The maintained dependency reader derives thirteen additional literal inputs
from this harness. Its generated manifest retains all 2,443 prior entries.
Four replacement-boarding fixture names are computed as name + '.sql', which
that reader deliberately cannot discover. A narrow classifier rule therefore
admits SQL files in that existing fixture directory. All four current files
and a future SQL fixture now select required server qualification; documentation
and unrelated fixture controls retain their prior classification. Future
migrations, signup fixtures, the harness and finite recovery source also select
the required proof.

The existing notification-receipt wiring law now checks the actual required
job, its PostgreSQL prerequisites and original aggregate. All six focused
assertions pass. Against exact pre-correction CI, classifier and manifest bytes,
the three new enforcement assertions fail while the three existing source
assertions pass. A synthetic native-process refusal exits 41 from the actual
step command; the unchanged aggregate rejects failure, cancellation, missing
results and unexplained skips, accepting only success. This bounded wiring
proof does not repeat or replace the retained native PostgreSQL qualification.
Complete-corpus manifest regeneration and required hosted CI remain provider
checks on the final integrated candidate.

Qualified migration SHA-256:
`ca17452416a77278270c590a9060dffce02ff07aca8ea8002558966ca8c83270`.
Qualified recovery SHA-256:
`4d1f332dcdf68be5c07f9fe0972cf75d7152e156aeba04b523116799dfb1f445`.

Initial submission: PR #13109, head `09fcb8bafb9bea980ad255da50f2897f32298871`.
The hosted native referral proof and incident-class proof passed. Two concrete
integration defects were corrected before resubmission: the alert producer now
literally names the existing Production Alerts task destination, and the
ownership workflow checks out the checkpoint directory its source references.
The corrected producer passed all 154 native cases again. The maintained sender
addressing reader reports no unaddressed or unknown sender, and all fifteen
ownership-map tests passed. Complete required CI remains pending.

The second hosted run at head `43258a688403c3bb28ee54bec6d89ed723995b9c`
identified three more integration requirements and one runner failure:

- The real production DDL detector scans comments as well as SQL. The newly
  added word `chips` made an existing placement-only trigger look like a balance
  writer. The comment now accurately says placement and financial state. No
  money-registry exemption was added. The native fixture now loads the exact
  live guard, detectors, registry schema, and all 25 protected balance-column
  names. It rejects the old comment and a real undeclared balance write, then
  installs the corrected definition with the guard enabled. All 161 checks pass.
- The TCP test harness now obtains its loopback port from the kernel. Its
  native run and the selected maintained port-allocation law pass.
- The existing alert-resolution registry now declares the canonical join
  notifier and its original-event resolution path. Both relevant declaration
  assertions pass locally; full historical corpus checks remain hosted.
- The schema admission checker incorrectly refused a new migration when it also
  redefined a live function known through an older manifest fragment. It now
  retains per-object promise verification while reporting the new migration as
  pending installation. All 76 direct checker tests pass, including five cases
  that failed before the repair. Missing promised objects and unreadable
  configured databases still fail. Existing-version edits still cannot claim
  pending status. No installed-schema manifest was falsified or hand edited.
- Accounting shard 3 failed before application tests because its runner did not
  load Ubuntu package indexes. The identical installer and package tuple
  succeeded on the previous head. No shared installer or test assertion was
  changed; the corrected head receives a fresh required run.
- One unchanged engine performance assertion also failed: telemetry-on tail
  cost ratio 2.03 versus the limit of 2. Its source and threshold are unchanged;
  the next required run must qualify it. No performance assertion was weakened.

The repository migration merge gate reports the next eligible window beginning
December 10 at 16:10 America/Chicago. This is the existing database installation
safeguard, not an engine activation prerequisite. No bypass, production DDL,
notification replay, or new release watcher has been used.

The phone-offer law had pinned the latest bonus definition to its original
migration filename. Its current-body assertions still enforce phone verification
and payment ordering. Historical preimage assertions now read that original file
explicitly, so a later compatible owning definition can be tested honestly.

## Close-Out Of Connected Failure Modes

| Cause                                                                    | Maintained correction                                                                                                                                                                              | Regression protection                                                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic no-code membership bypassed invite redemption                  | The existing atomic, claim, redemption, bonus, promo, and recorded-referral events call one canonical emitter after referral resolution.                                                           | Both race orders, current owner/agent/friend invite paths, numeric referrals, and delayed authentic referrals run against PostgreSQL. |
| A `joined` label and a cached success were treated as notification proof | A private unique event receipt records the member, club, inviter, and stable notification identity; both cached returns retry their stored club.                                                   | Before/after missing-notice proofs, repeated and concurrent calls, and original-request retries.                                      |
| Notification or push insertion could disappear silently                  | Notification and outbox persistence succeed together or leave a failed receipt and operational alert; inability to store the original intent cannot report a successful join.                      | Raised errors and silently suppressed receipt, notification, outbox, and queued-state writes.                                         |
| The generic push cap dropped an otherwise valid join event               | The canonical event writes its own durable intent to the existing push outbox; dispatcher consent and preferences remain authoritative.                                                            | Join intent survives the generic cap; ordinary notification cap behavior remains unchanged.                                           |
| Recovery could leave an obsolete firing alert                            | Successful retry resolves only its original matching operational event and retains original error evidence.                                                                                        | Original event identity, resolved state, and original error survive recovery.                                                         |
| Old joined labels outlived push delivery evidence                        | A receipt-less historical membership must be within the observed 30-day push retention horizon; recorded events retain their identity indefinitely.                                                | No expired legacy replay; existing receipt retries remain valid.                                                                      |
| Tests used a simplified notifier and a non-required workflow              | The required accounting shard uses actual notification schema, guards, mirror, and current function preimages. Future delivery writers and DDL require inclusion in its executable migration chain. | Migration, fixture and recovery inputs admit required qualification; native failures reach the protected Server Engine verdict.         |

The retained lowlevel `ClubsService.join` wrapper has no observed current product
caller. It creates membership before a separate explicit redemption. Current
Club Arena and World Hub flows use the atomic entrypoint. Emitting inside the
lowlevel membership implementation would precede explicit referral selection and
could notify the wrong inviter, so emission stays at completed owning events.

## Finite Recovery Of Missing Owner Notices

`scripts/ops/recover-kingfish-join-notices-20261210.sql` is a separate explicit
operation after verified protected installation. It calls only the canonical
emitter for the evidenced KingFish/Kings cohort from December 3 through December
7, refuses a cohort larger than twelve, and checks membership and reward rows
remain identical within a repeatable-read transaction. The source migration
does not backfill production data during DDL. Recovered notices show their actual
original join time and identify the delayed notification.

## Access And Policy Evidence

GitHub connector read and branch creation succeeded. Production access for the
investigation was read-only. Migration installation follows protected main and
the existing Apply Merged Migration route. No local database credentials were
copied. Repository policy version 2.9 and its four maintained policy hashes were
verified by `agent-policy.mjs read` at 2026-12-10T19:22:55Z and reread after resumption
at 2026-12-10T19:31:33Z, 2026-12-10T19:54:16Z, and 2026-12-10T20:21:53Z (manifest SHA-256
`dc5f397ae48569c86bcdfd7597f51705d5f42af82e903aa4c712f5371e14d038`,
current submitted head `06b997d60e69dad50d35eebf67b97638383454d2`). Applicable source,
publication, database, and hardening instructions were read before edits.

The cloud checkout's direct Git blob fetch stalled; exact-base files were read
through the GitHub connector and restored with their original blob identities.
Only explicitly reviewed changed files are submitted. Native PostgreSQL 17.12
tests run on a disposable loopback database, never on production players.

## Additional Report: Message Push On The Owner Phone

The owner subsequently reported missing phone push notifications for messages.
Read-only reconciliation at 2026-12-10T20:05:03Z found 21 substantive incoming
social messages in the previous 14 days: 20 direct and one group. Every message
had exactly one same-recipient, same-conversation notification and push within
three seconds. All 21 outbox rows were sent; none was missing or ambiguous.
The other legacy message tables had no incoming owner traffic in 90 days.

The latest isolated message at 19:48:05.024871Z had a notification at
19:48:05.350158Z, outbox at 19:48:05.436841Z, and successful provider outcome at
19:48:05.884Z. The Apple mobile subscription acknowledged at 19:48:07.530827Z;
the desktop acknowledged at 19:48:06.042760Z. That was the only owner outbox
event within the surrounding minute. Both subscriptions are active without
failure counters, and all relevant message preferences are enabled.

The current workers call the generic receipt after showNotification resolves.
Only the receipt RPC assigns last_receipt_at in the live database. This supports
worker/OS acceptance for the latest message. It is not a cryptographic
per-message receipt or proof that the owner saw a banner or heard a sound.
These records do not reproduce the signup event loss in ordinary messaging.

The API does have a separate failure boundary: it commits the message before
notification fan-out and skips fan-out on request replay. That connected source
reliability defect was reproduced with the actual route: after a committed
message's notification attempt fails, replay returns success without trying
notification again. A separate database-first repair is being qualified; the
signup candidate remains unchanged.

The owner confirmed that message notifications are present in iPhone Notification
Center but have no banner or sound. That is a presentation failure, distinct from
the demonstrated server durability defect. The owner was given Apple's supported
Unmute, Banners, Sounds, Immediate Delivery, and Focus checks, then asked whether
the existing phone Send Test produces a banner and sound. That device result is
still pending. The connected browser could not
initialize because the originating extension context was unavailable; no
self-test push or preference/subscription change was performed.

## Delivery Result (Closed Out December 11, 2026)

The integrated candidate (this branch, the message intent branch of PR #13111
and protected main) merged as squash `0e4287150` at 22:10 America/Chicago on
December 10, inside the migration merge window. Apply Merged Migration installed
`20261210191912_club_invite_join_notification_receipts` and drained
`20261210202312_messenger_send_commits_notification_intent` in order. Readback:
all nine changed function bodies match the merged file byte for byte (md5 of
`prosrc`), and `scripts/ops/verify-message-notification-intent.sql` is true for
every field. PR #13111 was closed as superseded.

The bounded recovery ran once at 22:24: exactly twelve candidates, twelve
receipts `queued`, twelve recovered notices and twelve outbox rows. The
dispatcher sent one digest push at 22:25 and digested the other eleven.
Membership and award rows were proved unchanged inside the transaction.

Follow-up found on December 11: the recovery cohort named only KingFish as the
recipient. Four Kings Club joins credited to other inviters, and two player
number referrals (referrer 4ef2075c, before the install) also lacked notices,
and the referral branch of the recipient derivation only accepts evidence within
one hour of `now()`. Both are owned by the signup-chain follow-up lane.
