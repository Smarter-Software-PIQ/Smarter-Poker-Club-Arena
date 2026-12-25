set local lock_timeout = '2s';

-- 1. Extend commander_venue_reward_rules with 3-5 tiers, approved accent colors,
--    structured automated tier perks, reset cadence, tournament entry points,
--    promo multiplier, and opt-in public directory publishing.
alter table public.commander_venue_reward_rules
  add column if not exists tier_count integer not null default 4
    check (tier_count between 3 and 5),
  add column if not exists tier5_label text not null default 'Elite'
    check (char_length(trim(tier5_label)) between 1 and 40),
  add column if not exists tier5_points integer not null default 1000
    check (tier5_points between 1 and 1000000000),
  add column if not exists tier5_perk text not null default ''
    check (char_length(tier5_perk) <= 120),
  add column if not exists standard_color text not null default '#7F97B0'
    check (standard_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists gold_color text not null default '#1054AE'
    check (gold_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists platinum_color text not null default '#BDD0E2'
    check (platinum_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists vip_color text not null default '#0C55C0'
    check (vip_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists tier5_color text not null default '#F2F7FF'
    check (tier5_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists gold_comp_multiplier numeric(5,2) not null default 1.00
    check (gold_comp_multiplier between 1.00 and 10.00),
  add column if not exists platinum_comp_multiplier numeric(5,2) not null default 1.00
    check (platinum_comp_multiplier between 1.00 and 10.00),
  add column if not exists vip_comp_multiplier numeric(5,2) not null default 1.00
    check (vip_comp_multiplier between 1.00 and 10.00),
  add column if not exists tier5_comp_multiplier numeric(5,2) not null default 1.00
    check (tier5_comp_multiplier between 1.00 and 10.00),
  add column if not exists gold_seat_discount_pct integer not null default 0
    check (gold_seat_discount_pct between 0 and 100),
  add column if not exists platinum_seat_discount_pct integer not null default 0
    check (platinum_seat_discount_pct between 0 and 100),
  add column if not exists vip_seat_discount_pct integer not null default 0
    check (vip_seat_discount_pct between 0 and 100),
  add column if not exists tier5_seat_discount_pct integer not null default 0
    check (tier5_seat_discount_pct between 0 and 100),
  add column if not exists gold_priority_waitlist boolean not null default false,
  add column if not exists platinum_priority_waitlist boolean not null default false,
  add column if not exists vip_priority_waitlist boolean not null default false,
  add column if not exists tier5_priority_waitlist boolean not null default false,
  add column if not exists reset_cadence text not null default 'lifetime'
    check (reset_cadence in ('lifetime', 'annual', 'quarterly', 'monthly')),
  add column if not exists points_per_tournament integer not null default 0
    check (points_per_tournament between 0 and 100000),
  add column if not exists promo_multiplier numeric(4,2) not null default 1.00
    check (promo_multiplier between 1.00 and 10.00),
  add column if not exists promo_multiplier_label text not null default ''
    check (char_length(promo_multiplier_label) <= 60),
  add column if not exists publish_on_public_page boolean not null default false;

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.commander_venue_reward_rules'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ~* 'vip_points\s*>\s*platinum_points'
      and conname <> 'commander_reward_rules_vip_order'
  loop
    execute format('alter table public.commander_venue_reward_rules drop constraint %I', c.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conname = 'commander_reward_rules_vip_order'
      and conrelid = 'public.commander_venue_reward_rules'::regclass
  ) then
    alter table public.commander_venue_reward_rules
      add constraint commander_reward_rules_vip_order
      check (
        gold_points > 0
        and platinum_points > gold_points
        and (tier_count < 4 or vip_points > platinum_points)
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'commander_reward_rules_tier5_order'
      and conrelid = 'public.commander_venue_reward_rules'::regclass
  ) then
    alter table public.commander_venue_reward_rules
      add constraint commander_reward_rules_tier5_order
      check (tier_count < 5 or tier5_points > vip_points);
  end if;
end $$;

-- 2. Extend commander_membership_plans with price-change grandfathering policy and price history.
alter table public.commander_membership_plans
  add column if not exists price_change_policy text not null default 'apply_at_next_renewal'
    check (price_change_policy in ('grandfather_existing', 'apply_at_next_renewal')),
  add column if not exists price_history jsonb not null default '[]'::jsonb
    check (jsonb_typeof(price_history) = 'array');

-- 3. Auditable ledger for Manager Bonus Points, VIP Status Match, and CSV Import starting points.
create table if not exists public.commander_reward_point_adjustments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id),
  member_id uuid not null references public.commander_members(id) on delete cascade,
  points_delta integer not null default 0 check (points_delta between -1000000 and 1000000),
  floor_tier text check (floor_tier is null or floor_tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  floor_expires_at timestamptz,
  source text not null default 'manager_bonus'
    check (source in ('manager_bonus', 'status_match', 'csv_import', 'promo_bonus', 'correction')),
  reason text not null default '' check (char_length(reason) <= 240),
  created_by_staff_id uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  check (points_delta <> 0 or floor_tier is not null)
);
alter table public.commander_reward_point_adjustments enable row level security;
revoke all on public.commander_reward_point_adjustments from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.commander_reward_point_adjustments to service_role;
create index if not exists commander_reward_point_adj_venue_member_idx
  on public.commander_reward_point_adjustments (venue_id, member_id, created_at desc);

-- 4. Deduplicated Tier-Up Milestone Events (surfaced on Check-In and Member Profile).
create table if not exists public.commander_reward_tier_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id),
  member_id uuid not null references public.commander_members(id) on delete cascade,
  previous_tier text not null,
  new_tier text not null,
  new_tier_label text not null,
  points_at_event integer not null default 0,
  cadence_bucket text not null default 'lifetime',
  acknowledged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (venue_id, member_id, new_tier, cadence_bucket)
);
alter table public.commander_reward_tier_events enable row level security;
revoke all on public.commander_reward_tier_events from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.commander_reward_tier_events to service_role;
create index if not exists commander_reward_tier_events_member_idx
  on public.commander_reward_tier_events (venue_id, member_id, created_at desc);