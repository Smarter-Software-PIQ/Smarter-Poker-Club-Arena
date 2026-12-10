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
subscriptions remain active, and device delivery receipts were present that day.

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

Local qualification is complete. Protected CI, merge, migration installation, and live push/device proof
remain pending. A source change is not a claim of production restoration.

The native PostgreSQL test exercises the actual notification and push schema,
mirror, recipient guards, and composed join functions. It covers the historical
failure before the fix, both claim/join orders, duplicate and concurrent calls,
pending memberships, blocked referrals, delivery insertion failures, and recovery
without changes to membership or money. Existing CI is widened to future migration
inputs, and unreviewed later writers fail explicitly.

- The final native PostgreSQL 17.12 run passed all 154 checks. It exercises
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

Qualified migration SHA-256:
`50d0b92c3dc9d5985507f98b5591583d44884178d4dc0a1d8890d241a54e1d38`.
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
| Tests used a simplified notifier and a fixed list of migration triggers  | The retained native workflow uses actual notification schema, guards, mirror, and current function preimages. Future delivery writers and DDL require inclusion in its executable migration chain. | All migration/fixture inputs trigger the existing workflow; unreviewed successor definitions fail visibly.                            |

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
at 2026-12-10T19:31:33Z. Applicable source,
publication, database, and hardening instructions were read before edits.

The cloud checkout's direct Git blob fetch stalled; exact-base files were read
through the GitHub connector and restored with their original blob identities.
Only explicitly reviewed changed files are submitted. Native PostgreSQL 17.12
tests run on a disposable loopback database, never on production players.
