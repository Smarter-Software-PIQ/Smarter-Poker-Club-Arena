-- The measured add-on rate (HorseTournamentDueAddOns.data.ts). Read-only. Each player once (mean of each player's own
-- rate), max share of one player per cell reported; cells keyed by free buy / paid x pko / flat / mystery / regular and
-- the two groups. Window: add-on periods 2026-11-29 06:00Z to 2026-12-14 06:00Z (Nov 29 to Dec 13, America/Chicago).
with t as (
  select id, case when free_buy then 'fb' else 'paid' end grp,
         case when free_buy then 'fb' else 'paid' end || '_' ||
         case when is_mystery_bounty then 'mystery' when is_pko then 'pko' when is_bounty then 'flat' else 'regular' end cls,
         addon_period_started_at s, addon_period_ends_at e
  from tournaments
  where add_on_available and addon_period_started_at is not null
    and addon_period_started_at >= '2026-11-29 06:00Z' and addon_period_ends_at < '2026-12-14 06:00Z'
    and upper(tournament_type) = 'MTT' and coalesce(variant, '') <> 'satellite'
    and status in ('COMPLETED', 'FINISHED', 'completed', 'finished')),
e as (
  select t.grp, t.cls, p.user_id, p.add_on::int took
  from t join tournament_players p on p.tournament_id = t.id
  where p.registered_at < t.e and (p.eliminated_at is null or p.eliminated_at > t.s)),
u as (select cls k, user_id, took from e union all select grp || '_all', user_id, took from e),
pp as (select k, user_id, count(*) n, avg(took) r from u group by 1, 2)
select k, count(*) players, sum(n) opps, round(avg(r)::numeric, 4) rate_each_player_once,
       round((max(n)::numeric / sum(n)), 4) max_share, round((stddev_samp(r) / sqrt(count(*)))::numeric, 4) se
from pp group by k order by k;
