-- How far people move the two add-on field totals (HorseTournamentFinalAddOnShare.data.ts and
-- HorseTournamentDueAddOns.data.ts; fieldTotal.test in docs/horse-measured-tables.json; pooled42, 2026-12-25). Read-only;
-- counts only, no name. Per class and group, EACH EVENT ONCE: the share with everybody, the share of the same event with
-- people's entries, rebuys and add-ons taken out, and the largest difference of one event. __TO__ is the end of the fit
-- window: 2026-12-18T12:00Z for the final share (it gives the nine stored cells back), 2026-12-14T06:00Z for the seated rate.
with t as (
  select id, case when free_buy then 'fb' else 'paid' end grp,
         case when free_buy then 'fb' else 'paid' end || '_' ||
         case when is_mystery_bounty then 'mystery' when is_pko then 'pko' when is_bounty then 'flat' else 'regular' end cls,
         addon_period_started_at s, addon_period_ends_at e
  from tournaments
  where add_on_available and addon_period_started_at is not null
    and addon_period_started_at >= '2026-11-29 06:00Z' and addon_period_ends_at < '__TO__'
    and upper(tournament_type) = 'MTT' and coalesce(variant, '') <> 'satellite' and satellite_target_id is null
    and status in ('COMPLETED', 'FINISHED', 'completed', 'finished')),
q as (
  select t.id, t.grp, t.cls, coalesce(pr.is_horse, false) horse, 1 + coalesce(p.rebuys, 0) buys, p.add_on::int took,
    (p.registered_at < t.e and (p.eliminated_at is null or p.eliminated_at > t.s)) seated
  from t join tournament_players p on p.tournament_id = t.id left join profiles pr on pr.id = p.user_id),
r as (
  select id, grp, cls, 'final' what, sum(buys) n, sum(took) y, sum(buys) filter (where horse) hn, sum(took) filter (where horse) hy
  from q group by 1, 2, 3
  union all
  select id, grp, cls, 'seated', count(*), sum(took), count(*) filter (where horse), sum(took) filter (where horse)
  from q where seated group by 1, 2, 3),
u as (select what, cls k, n, y, hn, hy from r union all select what, grp || '_all', n, y, hn, hy from r)
select what, k, count(*) events, round(avg(y::numeric / n), 5) everybody, round(avg(hy::numeric / hn), 5) without_people,
       round((array_agg(y::numeric / n - hy::numeric / hn order by abs(y::numeric / n - hy::numeric / hn) desc))[1], 4) largest_event,
       sum(n - hn) people_n, sum(n) people_of
from u where n > 0 and hn > 0 group by what, k order by what, k;
