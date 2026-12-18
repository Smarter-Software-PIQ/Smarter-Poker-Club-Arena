# Messenger accounting threads stop at the newest answer (2026-12-17)

## What paged
`fn_ca_hand_gap_watch` (incident 7c5dcaa6) and `ClubArenaFleetNextHandGapPhaseSlow`
(f38f05ca): cash hands ending on a fold reached the next deal 2.7 to 4.0 s late at p95.

## What was read
- The late hands came in two waves, 23:42-23:45 and 23:53-23:55 UTC, three tables at
  once: the Satellite Into Sunday 200 launch (23:45:00) and the synchronized
  tournament break (23:55:00).
- The engine's roster read costs 0.84 ms mean in Postgres (126 ms max). The wait was
  PostgREST's 40-connection pool: in those minutes every endpoint's edge p95 rose from
  ~200 to ~850 ms, with 5xx.
- The holder: `fn_messenger_private_accounting_threads`, 629 calls in those 7 minutes,
  141 of them 8 s timeouts, about 3,000 s of database time. Since 2026-12-13: 113,053
  calls averaging 530 ms, the largest consumer measured. The World Hub inbox (Vercel,
  service key) polls it every ~20 s with four requests.

## The cause
`fn_messenger_accounting_threads` called `fn_messenger_message_visible_to` (two
SECURITY DEFINER calls deep) and the legacy correction identity for every statement,
every delivery and, for the preview, every message of the thread until one passed.
One 711-message thread cost 1.9 to 3.0 s from either side. A sender walked the whole
history because none of the recipient's invoices is visible to them.

## Why it broke
The function was written and tested against short threads. Accounting threads grow
with every weekly invoice and receipt, so its cost grew silently with history while
the inbox kept polling at a fixed rate. Nothing measured it per call: it only showed
as pool pressure on everything else, which surfaced as delayed deals at the
moments the engine itself was busiest.

## The fix
`20261218001243`: each of the three questions is an existence or newest-row question,
so each stops at its first answer; a message whose every delivery carries an invoice
to an agent or player with no immediate delivery of that invoice to the viewer is
passed over with index reads, which is false for both visibility functions anyway.

## Proof
Rolled-back probe on production, old body against new: 530 viewer/conversation pairs
(random senders, random recipients, the longest threads from both sides, agents with
weekly statements), 0 differing rows; 14.0 s -> 3.0 s in total, long threads
6,491 ms -> 13 ms.

## Hardening
`tests/messenger-threads-stop-at-the-newest-answer.law.test.ts` refuses a later
definition that brings back a materialized all-messages visibility set, drops the
newest-first preview, or loses the unreachable-invoice gate.

## Second pass (2026-12-18, `20261218043137`)
Measured in production after `20261218001243` installed at 04:24 UTC: the poll
went from p50 2,394 ms / p95 5,662 ms with 8 s timeouts to p50 348 ms / p95
783 ms with none. One shape was still slow: a viewer whose 584-message threads
are entirely visible to him paid 1.9-2.5 s, because Postgres computed the
preview lateral's visibility column for every row before the ORDER BY ...
LIMIT 1 sort. The preview is now an explicit newest-first walk that returns at
its first answer, and the law pins the walk instead of LIMIT 1.
