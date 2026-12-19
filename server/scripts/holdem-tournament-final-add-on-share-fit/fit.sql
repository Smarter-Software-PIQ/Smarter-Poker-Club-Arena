-- The measured final add-ons per entry-or-rebuy (HorseTournamentFinalAddOnShare.data.ts). Read-only. EACH EVENT ONCE:
-- the share of a cell is the mean over completed events of (add-ons taken by the end) / (entries + rebuys by the end);
-- the largest single event's share of the cell's purchases is reported. Cells: free buy / paid x pko / flat / mystery /
-- regular, and the two groups. Window: add-on periods started 2026-11-29 06:00Z or later and ended before
-- 2026-12-18 12:00Z (Nov 29 to the morning of Dec 18, America/Chicago), all before the grade window (Dec 19 on).
with t as (
  select id, case when free_buy then 'fb' else 'paid' end grp,
         case when free_buy then 'fb' else 'paid' end || '_' ||
         case when is_mystery_bounty then 'mystery' when is_pko then 'pko' when is_bounty then 'flat' else 'regular' end cls
  from tournaments
  where add_on_available and addon_period_started_at is not null
    and addon_period_started_at >= '2026-11-29 06:00Z' and addon_period_ends_at < '2026-12-18 12:00Z'
    and upper(tournament_type) = 'MTT' and coalesce(variant, '') <> 'satellite' and satellite_target_id is null
    and status in ('COMPLETED', 'FINISHED', 'completed', 'finished')),
p as (
  select t.id, t.grp, t.cls, count(*) entries, sum(coalesce(p.rebuys, 0)) rebuys, sum(p.add_on::int) addons
  from t join tournament_players p on p.tournament_id = t.id
  group by 1, 2, 3 having count(*) + sum(coalesce(p.rebuys, 0)) > 0),
u as (
  select cls k, addons::numeric / (entries + rebuys) f, entries + rebuys w from p
  union all select grp || '_all', addons::numeric / (entries + rebuys), entries + rebuys from p)
select k, count(*) events, round(avg(f), 4) share_each_event_once,
       round((stddev_samp(f) / sqrt(count(*)))::numeric, 4) se, round(max(w)::numeric / sum(w), 4) max_share, sum(w) purchases
from u group by k order by k;
