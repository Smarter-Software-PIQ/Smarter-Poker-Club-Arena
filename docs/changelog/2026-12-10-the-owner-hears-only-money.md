# 2026-12-10 The Owner Hears Only Money

## What Happened

On 2026-12-09 the SmarterPokerOfficial account sent Dan 17+ Messenger messages and phone pushes in one day: ENGINE HEALTH ENDPOINT UNREACHABLE and RECOVERED (engine-crash-alarm status changes), engine DRILL notices, AI AGENT NEEDED escalations for monitoring alarms such as PagerDeliveryFailing, and reminders. In the previous seven days the owner conversation received 30 status changes, 12 escalations and 1 reminder from the Reliability Controller, and 21 reliability pushes in three days.

## Owner Decision

Dan, 2026-12-10 01:25 Chicago, replied "NARROW": stop every reliability message except genuine critical money-integrity problems, and send those as at most one short daily summary. An earlier draft that silenced everything, money included (branch `fix/owner-receives-no-reliability-messages`, migration 20261210052847), was rejected and never merged.

## The Change (Migration 20261210073140)

- `smarter_private.reliability_owner_hears(incident)` is the whole policy: `incident_class = 'money_integrity'`, `severity = 'critical'`, and not a drill.
- `reliability_enqueue_notification` queues only an escalation for such an incident. Every other notification (other classes, warnings, drills, engine-crash-alarm status changes, reminders, validation messages) is born `suppressed_observe`, with its rendered handoff still on the row.
- `reliability_escalate` attaches a money incident only to a money escalation still waiting for the summary, so it is never hidden inside a message that already went out.
- `reliability_deliver_notifications` never sends by itself. It suppresses anything waiting that is not a money escalation and, on the controller tick, calls `reliability_owner_money_summary`.
- `reliability_owner_money_summary` sends at most one Messenger message (and one push) per America/Chicago day, from 08:00 Chicago, listing every new critical money-integrity incident since the last summary. `smarter_private.reliability_owner_money_summaries` is keyed by the Chicago date, so a second summary on one day cannot be written. A day with nothing new sends nothing.
- `reliability_settings.notify_mode` and `max_dm_per_hour` are no longer read anywhere on the send path: a settings flip cannot reopen the noise.
- `fn_ca_note_cycle_did_not_seal` records the cutover cycle note and no longer writes into the owner conversation.
- `fn_reliability_drill('verify')` now passes when the drill is recorded and withheld (suppressed row, no message, no push). The manual drill runner and workflow read `withheld`.

Incidents, observations, rendered handoffs, claims (`fn_claim_reliability_incident`) and the incident state machine are unchanged: agents keep working every incident from the tables.

## Not Changed

- Business messages from the same sender (invoice reminders, weekly close posts, satellite award receipts) are not reliability alerts.
- The separate owner bell page path (`fn_ca_a_real_alert_reaches_the_owner`, `system` notifications such as "Merged Migration Not Installed") is not a SmarterPokerOfficial message and is outside this decision.

## Follow-Up: The Engine Crash Email (Same Decision)

The 2026-12-03 Alertmanager route that emailed the owner for EngineDown, EngineScrapeDown and EngineRestartedOutsideTheBreak (`email-engine-crash`) is retired. Those alerts still reach the operational inbox (`codex-inbox`) and the critical email to admin@smarter.poker. The receiver name stays, empty, because deploy-monitoring.yml refuses to drop a live receiver name. The only route that still emails the owner is `email-delivery-loss` (the inbox road itself is down, at most once a day). `tests/the-owner-hears-only-money.law.test.ts` pins that no other receiver carries the owner's address.

## Laws

- New: `tests/the-owner-hears-only-money.law.test.ts`.
- Rewritten to the new policy: `tests/an-engine-alarm-never-waits-behind-the-hourly-message-cap.law.test.ts`, `tests/an-engine-crash-reaches-the-owner-with-its-cause.law.test.ts`, `tests/a-missed-cycle-note-reaches-the-owner-once.law.test.ts` (docs only).
