-- How many Horse decisions of one Chicago day read an old head for the winner of the knockout before (read only).
-- Run on a read-only connection; set the day in `day`. About one minute for a half day of progressive-bounty play.
-- A head is old when the one recorded with the decision is below the head at the knockout plus what the bounty ledger
-- added for it. call_spots: the winner is all in and the deciding Horse covers him (the decisions a head can change).
-- With horseKnockoutHeadIsCurrentNextHand on, the recorded heads are still the ledger's: subtract the hands that carry
-- the receipt horse_knockout_head_current_applied. Why: docs/horse-root-causes.d/the-head-after-a-knockout-was-one-hand-old.md
WITH day AS (
  SELECT timestamp '2026-12-21 00:00' AT TIME ZONE 'America/Chicago' AS a,
         timestamp '2026-12-21 12:00' AT TIME ZONE 'America/Chicago' AS b
), k AS (
  SELECT o.hand_id, o.table_id, b.collector_player_id AS winner, sum(round(b.added_to_collector_bounty * 100)) AS added
  FROM day, public.tournament_bounty_obligations o
  JOIN public.tournament_bounties b ON b.bounty_obligation_id = o.id
  WHERE o.created_at >= day.a AND o.created_at < day.b AND b.added_to_collector_bounty > 0 AND o.hand_id IS NOT NULL
  GROUP BY 1, 2, 3
), n AS (
  SELECT k.*, next.id AS next_id, next.actions AS next_actions, ko.actions AS ko_actions,
    (SELECT (p->>'seat')::int FROM jsonb_array_elements(ko.players) p WHERE p->>'userId' = k.winner::text) AS ko_seat,
    (SELECT (p->>'seat')::int FROM jsonb_array_elements(next.players) p WHERE p->>'userId' = k.winner::text) AS next_seat
  FROM k
  JOIN public.hand_history ko ON ko.id = k.hand_id
  CROSS JOIN LATERAL (
    SELECT h.id, h.actions, h.players FROM public.hand_history h
    WHERE h.table_id = k.table_id AND h.created_at > ko.created_at AND h.created_at < ko.created_at + interval '4 minutes'
    ORDER BY h.created_at LIMIT 1
  ) next
), d AS (
  SELECT n.next_id, n.added, a.v,
    (SELECT (x->>1)::numeric FROM jsonb_array_elements(a.v #> '{publicNode,tournamentStage,bounty,headsBySeat}') x
      WHERE (x->>0)::int = n.next_seat) AS head_read,
    (SELECT max((x->>1)::numeric) FROM jsonb_array_elements(n.ko_actions) q,
      jsonb_array_elements(q #> '{publicNode,tournamentStage,bounty,headsBySeat}') x
      WHERE (x->>0)::int = n.ko_seat) AS head_before,
    (SELECT x FROM jsonb_array_elements(a.v #> '{publicNode,seats}') x WHERE (x->>0)::int = n.next_seat) AS winner_seat,
    (SELECT x FROM jsonb_array_elements(a.v #> '{publicNode,seats}') x WHERE x->>0 = a.v->>'seat') AS own_seat
  FROM n CROSS JOIN LATERAL jsonb_array_elements(n.next_actions) a(v)
  WHERE n.next_seat IS NOT NULL AND a.v->>'origin' = 'horse_policy' AND (a.v->>'seat')::int <> n.next_seat
)
SELECT count(DISTINCT next_id) AS hands,
  count(DISTINCT next_id) FILTER (WHERE head_read < head_before + added) AS hands_with_an_old_head,
  count(*) AS decisions,
  count(*) FILTER (WHERE head_read < head_before + added) AS decisions_on_an_old_head,
  count(*) FILTER (WHERE head_read < head_before + added AND (winner_seat->>6)::int = 2
    AND (a_call.to_call) > 0
    AND (own_seat->>1)::numeric + (own_seat->>3)::numeric >= (winner_seat->>3)::numeric) AS call_spots
FROM d CROSS JOIN LATERAL (SELECT (d.v #>> '{publicNode,toCall}')::numeric AS to_call) a_call;
