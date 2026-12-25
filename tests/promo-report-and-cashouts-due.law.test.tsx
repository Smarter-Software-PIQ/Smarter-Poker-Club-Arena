/**
 * LAW: OWNERS SEE WHAT A PROMO COST AND WHAT IS DUE, FOR HUMANS ONLY (2026-12-25).
 *
 * The figures and the due list are played through the real SQL on a scratch
 * PostgreSQL; the card is rendered with and without the new database fields.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../src/components/agent/AgentCashoutPanel', () => ({
  default: ({ clubId }: { clubId: string }) => <div data-testid="queue">{clubId}</div>,
}));
import OperatorPromoHealthCard from '../src/components/promo/OperatorPromoHealthCard';

const CLUB = '22222222-2222-4222-8222-222222222222';

describe('the card', () => {
  let roi: Record<string, unknown>;
  let due: unknown;
  beforeEach(() => {
    roi = {
      ok: true,
      scope_type: 'club',
      scope_id: CLUB,
      days: 30,
      buckets: [],
      total_granted: 500,
      total_cashouts_approved: 50,
      net_cashout_ratio: 0.1,
    };
    due = null;
    rpc.mockReset();
    rpc.mockImplementation(async (name: string) => {
      if (name === 'fn_ca_promo_operator_health_summary')
        return {
          data: { ok: true, scope_type: 'club', scope_id: CLUB, human_open_grants: 1 },
          error: null,
        };
      if (name === 'fn_ca_promo_roi_summary') return { data: roi, error: null };
      if (name === 'fn_ca_promo_cashouts_due')
        return due ? { data: due, error: null } : { data: null, error: { message: 'missing' } };
      return { data: null, error: null };
    });
  });

  it('works before the migration: no due list, no invented outcome figures', async () => {
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    await waitFor(() => expect(screen.getByText('500.00')).toBeInTheDocument());
    expect(screen.queryByTestId('promo-report-fees-paid')).toBeNull();
    expect(screen.queryByTestId('promo-cashouts-due')).toBeNull();
  });

  it('shows the outcome, and 7 or 30 days on request', async () => {
    Object.assign(roi, {
      promo_players: 4,
      fees_paid: 123.45,
      returned_to_fund: 20,
      promo_cashed_out: 60,
      became_depositors: 2,
    });
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    expect((await screen.findByTestId('promo-report-fees-paid')).textContent).toContain('123.45');
    expect(screen.getByTestId('promo-report-depositors').textContent).toContain('2');
    fireEvent.click(screen.getByTestId('promo-report-7d'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith(
        'fn_ca_promo_roi_summary',
        expect.objectContaining({ p_days: 7 })
      )
    );
    expect(screen.getByTestId('promo-report-7d')).toHaveAttribute('aria-pressed', 'true');
  });

  it.each(['club', 'union'] as const)('never says Human on the %s card', async (scopeType) => {
    Object.assign(roi, {
      promo_players: 1,
      fees_paid: 1,
      returned_to_fund: 1,
      promo_cashed_out: 1,
      became_depositors: 1,
    });
    roi.buckets = [{ bucket: 'freeroll', granted: 5, human_players: 1 }];
    due = { ok: true, count: 0, total: 0, requests: [] };
    const { container } = render(<OperatorPromoHealthCard scopeType={scopeType} scopeId={CLUB} />);
    const says = () => {
      const labels = [...container.querySelectorAll('[aria-label],[title]')].map(
        (el) => `${el.getAttribute('aria-label')} ${el.getAttribute('title')}`
      );
      return `${container.textContent} ${labels.join(' ')}`;
    };
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    expect(says()).not.toMatch(/human|horse/i);
    fireEvent.click(screen.getByTestId('health-human-expiring-7d'));
    expect(says()).not.toMatch(/human|horse/i);
    await screen.findByTestId('promo-report-fees-paid');
    await screen.findByText('No Promo Chips Expire Within 7 Days.');
    expect(says()).toContain('Promo Chips Locked');
    expect(says()).toContain('Promo Winnings Locked');
    expect(says()).not.toMatch(/human|horse/i);
  });

  it('lists what is due, flags linked accounts but not a shared address, and opens the queue', async () => {
    const row = (id: string, signals: string[]) => ({
      cashout_id: id,
      player_id: id,
      player_name: `Player ${id}`,
      amount: 60,
      payout_opens_at: '2027-01-15T06:00:00Z',
      linked_signals: signals,
    });
    due = {
      ok: true,
      count: 2,
      total: 120,
      requests: [row('a', ['shared_device']), row('b', ['shared_claim_ip'])],
    };
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    const list = await screen.findByTestId('promo-cashouts-due');
    expect(list.textContent).toContain('120.00 Chips Owed');
    const first = screen.getByTestId('promo-cashout-due-a');
    expect(first.textContent).toContain('Payout Opens January 15, 2027');
    expect(first.textContent).toContain('Linked Accounts');
    expect(screen.getByTestId('promo-cashout-due-b').textContent).not.toContain('Linked Accounts');
    expect(screen.queryByTestId('queue')).toBeNull();
    fireEvent.click(screen.getByTestId('promo-cashouts-open-queue'));
    expect((await screen.findByTestId('queue')).textContent).toBe(CLUB);
  });
});

const WORLD = `
  create table if not exists clubs(id uuid primary key, name text, owner_id uuid, settings jsonb, union_id uuid);
  create table if not exists union_clubs(union_id uuid, club_id uuid);
  create table if not exists notifications(id uuid default gen_random_uuid(), user_id uuid, actor_id uuid, type text, title text,
    message text, link text, action_url text, data jsonb, metadata jsonb, read boolean, created_at timestamptz default clock_timestamp());
  create table if not exists club_invite_promo_offers(user_id uuid, phone_sha256 text, email_sha256 text, claim_ip_sha256 text);
  create table if not exists ca_browser_bindings(browser_token text, user_id uuid);
  create table if not exists ca_club_rake_daily_user(club_id uuid, day date, user_id uuid, rake_cents bigint);
  create or replace function fn_notify_display_name(uuid) returns text language sql as $$select 'Player'$$;
  create or replace function fn_club_effective_min_cashout(uuid) returns numeric language sql as 'select 50::numeric';
  create or replace function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'owner'$$;
  create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
  create or replace function fn_ca_is_club_staff(uuid, uuid) returns boolean language sql as $$select $2 = lu('own')$$;
  create or replace function fn_is_union_operator(uuid, uuid) returns boolean language sql as 'select false';
  create or replace function fn_ca_raise_drift_incident(p_source text,p_classification text,p_severity text,p_dedupe_key text,
    p_layer text default null,p_entity_type text default null,p_suspected_cause text default null,p_metadata jsonb default null)
    returns uuid language sql as 'select gen_random_uuid()';
  create schema if not exists cron;
  create table if not exists cron.job(jobid bigint, jobname text, active boolean);
  create table if not exists cron.job_run_details(jobid bigint, runid bigint, status text, end_time timestamptz);
  select l_new('own'); insert into clubs(id,name,owner_id) values(cl(),'Kings',lu('own'));`;

describe('the figures', () => {
  let story: PromoStory;
  beforeAll(() => {
    story = PromoStory.start([]);
    story.play(WORLD);
    for (const step of [
      '_promo_only_cashouts_are_approved_from_the_15th.sql',
      '_players_and_owners_hear_before_a_promo_deadline.sql',
      '_promo_limits_follow_real_deposits.sql',
      '_owners_see_what_promos_cost_and_what_is_due.sql',
    ])
      story.migrate(step);
    story.play(`
      select l_new('a'); select l_promo('a',100); select pg_sleep(0.01); select l_dep('a',40);
      select l_new('b'); select l_dep('b',40); select pg_sleep(0.01); select l_promo('b',30);
      select l_new('c'); select l_promo('c',20); select pg_sleep(0.01); select l_dep('c',10);
      alter table chip_ledger disable trigger user;
      update club_members set chip_balance=chip_balance-10 where user_id=lu('c');
      select l_led('c','player_wallet',lu('c'),'agent_wallet',lu('agent'),'club_bank_claim',10);
      select l_led('c','player_wallet',lu('c'),'union_wallet',cl(),'reversal',5);
      alter table chip_ledger enable trigger user;
      select l_new('hrs'); select l_promo('hrs',999); select l_dep('hrs',5); update profiles set is_horse=true where id=lu('hrs');
      insert into ca_club_rake_daily_user values(cl(),current_date,lu('a'),1234),(cl(),current_date,lu('hrs'),99999),(cl(),current_date,lu('own'),500);`);
  }, 240_000);
  afterAll(() => story?.stop());

  const as = (who: string, sql: string) => {
    const out = story
      .play(`select set_config('test.uid',lu('${who}')::text,false); ${sql}`)
      .split('\n');
    return JSON.parse(out[out.length - 1]);
  };

  it('count humans only; a deposit before the promo or one taken back converts nobody', () => {
    const report = as('own', `select fn_ca_promo_roi_summary('club',cl(),7);`);
    expect(report).toMatchObject({
      ok: true,
      total_granted: 150,
      promo_given: 150,
      promo_players: 3,
      fees_paid: 12.34,
      returned_to_fund: 5,
      promo_cashed_out: 0,
      became_depositors: 1,
    });
    expect(report.buckets).toHaveLength(6);
  });

  it('refuse anyone who does not run the club', () => {
    for (const read of ['fn_ca_promo_cashouts_due(cl())', `fn_ca_promo_roi_summary('club',cl(),7)`])
      expect(as('a', `select ${read};`)).toMatchObject({ ok: false, reason: 'not_authorized' });
  });

  it('list every promo request with its date, its total and its linked accounts', () => {
    story.play(`insert into ca_browser_bindings values('one',lu('c')),('one',lu('a'));
      insert into cashout_requests(id,club_id,player_id,amount,status,created_at) values
        (md5('due')::uuid,cl(),lu('c'),60,'pending',now()),(md5('own')::uuid,cl(),lu('b'),40,'pending',now());`);
    const due = as('own', 'select fn_ca_promo_cashouts_due(cl());');
    expect(due).toMatchObject({ ok: true, count: 1, total: 60 });
    expect(due.requests[0].linked_signals).toEqual(['shared_device']);
    expect(Date.parse(due.requests[0].payout_opens_at)).not.toBeNaN();
    story.play(`alter table cashout_requests disable trigger trg_ca_promo_cashout_eligibility_guard;
      update cashout_requests set status='approved' where id=md5('due')::uuid;
      alter table cashout_requests enable trigger trg_ca_promo_cashout_eligibility_guard;`);
    expect(as('own', `select fn_ca_promo_roi_summary('club',cl(),7);`).promo_cashed_out).toBe(60);
  });

  it('go to the owner once a week, Mondays from 9 AM Chicago', () => {
    // The Monday after today, at 8:59 and at 9:01 in Chicago.
    const monday = (
      time: string
    ) => `((date_trunc('week', now() at time zone 'America/Chicago') + interval '7 days'
      + interval '${time}') at time zone 'America/Chicago')`;
    const send = (time: string) =>
      story.play(`select fn_ca_promo_send_weekly_reports(5, ${monday(time)});`);
    expect(send('8 hours 59 minutes')).toBe('0');
    expect(send('9 hours 1 minute')).toBe('1');
    expect(send('9 hours 16 minutes')).toBe('0');
    expect(story.play(`select fn_ca_promo_send_weekly_reports(5, ${monday('33 hours')});`)).toBe(
      '0'
    );
    const message = story.play(
      `select message from notifications where user_id=lu('own') and type='promo_weekly_report';`
    );
    expect(message).toMatch(
      /^Kings Last 7 Days: .* Promo Chips To 3 Players\. Fees They Paid: 12\.34\./
    );
    expect(message).not.toMatch(/human|horse/i);
    const job = story.play(
      `select prosrc from pg_proc where oid='public.fn_ca_promo_send_rule_notices(integer)'::regprocedure;`
    );
    expect(job).toContain('fn_ca_promo_send_weekly_reports(5)');
  });
});
