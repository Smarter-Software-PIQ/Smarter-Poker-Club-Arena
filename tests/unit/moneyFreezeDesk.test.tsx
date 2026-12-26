/**
 * The Money Freeze desk: the owner sees why every chip stopped before Unfreeze, and nothing clears a
 * freeze except a written reason and a confirm. The database functions are stand-ins (supabase.rpc is
 * mocked in tests/setup.ts); tests/sql/money-tripwire-2026-12-11/cases-replay.sql proves the real ones.
 */
import { execFileSync } from 'node:child_process';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import MoneyFreezePage from '../../src/pages/admin/MoneyFreezePage';
import { ledgerName, readMoneyFreeze } from '../../src/services/moneyFreezeService';

const confirmDialog = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/common/confirmDialog', () => ({ confirmDialog }));

const rpc = vi.mocked(supabase.rpc);
const originalRpc = rpc.getMockImplementation();
const EVIDENCE = 'fn_ca_emergency_money_freeze_evidence';
const CLEAR = 'fn_ca_emergency_money_freeze_clear_one';

const frozen = (id = 'f1', category = 'horse_funding') => ({
  ok: true,
  open: true,
  freeze: {
    id,
    opened_at: '2026-12-23T17:46:00Z',
    reason: 'money-tripwire automatic freeze: 2355159.70 chips left the house',
    automatic: true,
    cleared_at: null,
    clear_reason: null,
  },
  evidence: {
    amount: 2355159.7,
    threshold: 2000000,
    window_minutes: 60,
    movements: 660,
    recipients: 660,
    top_categories: [{ category, total: 2355159.7 }],
    routes: [
      {
        from_type: 'club_treasury',
        to_type: 'player_wallet',
        category,
        total: 2355159.7,
        recipients: 660,
      },
    ],
    known_routine: {
      matches: category === 'horse_funding',
      share_percent: category === 'horse_funding' ? 100 : 0,
      categories: category === 'horse_funding' ? ['horse_funding'] : [],
    },
  },
  history: [
    { id, opened_at: '2026-12-23T17:46:00Z', cleared_at: null, reason: 'x', clear_reason: null },
  ],
});

let answers: unknown[];
let clears: unknown[];
beforeEach(() => {
  answers = [frozen()];
  clears = [];
  confirmDialog.mockReset().mockResolvedValue(true);
  rpc.mockImplementation(((name: string, args?: unknown) => {
    if (name === EVIDENCE)
      return Promise.resolve({
        data: answers.length > 1 ? answers.shift() : answers[0],
        error: null,
      });
    if (name === CLEAR) {
      clears.push(args);
      answers = [{ ...frozen(), open: false }];
      return Promise.resolve({ data: { ok: true, freeze_id: 'f1' }, error: null });
    }
    return Promise.resolve({ data: null, error: null });
  }) as never);
});
afterEach(() => {
  rpc.mockImplementation(originalRpc as never);
});

const open = () =>
  render(
    <MemoryRouter>
      <MoneyFreezePage />
    </MemoryRouter>
  );
const key = () => screen.findByRole('button', { name: 'Unfreeze' }) as Promise<HTMLButtonElement>;
const writeReason = (text: string) =>
  fireEvent.change(screen.getByLabelText(/Why It Is Safe/), { target: { value: text } });

describe('the Money Freeze desk', () => {
  it('shows the amount, line, recipients, category, route and the known routine', async () => {
    open();
    expect(await screen.findByText('Matches A Known Routine')).toBeInTheDocument();
    expect(screen.getAllByText('2,355,160').length).toBeGreaterThan(1);
    expect(screen.getByText('2,000,000')).toBeInTheDocument();
    expect(screen.getByText('Horse Top-Ups')).toBeInTheDocument();
    expect(screen.getByText('Club Bank To Player Wallets')).toBeInTheDocument();
    expect(screen.getByText('Horse Top-Ups · 660 Recipients')).toBeInTheDocument();
  });

  it('says what is stopped and what continues, and never that every chip is frozen (2026-12-25)', async () => {
    const now = frozen();
    Object.assign(now.evidence, { tripped_at: '2026-12-23T17:46:00Z' });
    answers = [now];
    const { container } = open();
    expect(
      await screen.findByText(/Chip Moves Are Stopped Since .* Hands In Progress Continue/)
    ).toBeInTheDocument();
    expect(container.textContent).toMatch(/As Of Dec 23/);
    // What a freeze stops is behind the page's own "?", as on every workspace.
    fireEvent.click(screen.getByRole('button', { name: 'Page Help' }));
    expect(
      await screen.findByText(/A Freeze Stops Buy-Ins, Payouts, Transfers And Cashier Moves/)
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Every Chip/);
  });

  it('says so when the money is not a known routine', async () => {
    answers = [frozen('f1', 'club_bank_send')];
    open();
    expect(await screen.findByText('Not A Known Routine')).toBeInTheDocument();
    expect(
      screen.getByText('Find Out Who Sent These Chips Before Unfreezing.')
    ).toBeInTheDocument();
  });

  it('says who was paid, so a top-up label on a payout to people is seen (2026-12-25)', async () => {
    const people = frozen('f1', 'club_bank_send');
    Object.assign(people.evidence.routes[0], { category: 'horse_funding', to_horses: false });
    answers = [people];
    open();
    expect(await screen.findByText('Not A Known Routine')).toBeInTheDocument();
    expect(screen.getByText('Horse Top-Ups · 660 People')).toBeInTheDocument();
  });

  it('stays shut until a reason is written, and a cancelled confirm clears nothing', async () => {
    open();
    expect(await key()).toBeDisabled();
    writeReason('  short   ');
    expect(await key()).toBeDisabled();
    writeReason('Checked: Horse top-up');
    confirmDialog.mockResolvedValue(false);
    fireEvent.click(await key());
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(await key()).toBeEnabled();
    expect(clears).toEqual([]);
  });

  it('clears once with the reason after the confirm, then shows it is over', async () => {
    open();
    await key();
    writeReason('  Checked: Horse top-up  ');
    fireEvent.click(await key());
    fireEvent.click(screen.getByRole('button', { name: /Unfreeze|Checking/ }));
    expect(await screen.findByText(/Unfrozen\. Chips Can Move Again/)).toBeInTheDocument();
    expect(clears).toEqual([{ p_freeze_id: 'f1', p_reason: 'Checked: Horse top-up' }]);
    expect(screen.queryByRole('button', { name: 'Unfreeze' })).toBeNull();
  });

  it('never clears a freeze the owner has not seen', async () => {
    answers = [frozen('f1'), frozen('f2', 'club_bank_send')];
    open();
    await key();
    writeReason('Checked: Horse top-up');
    fireEvent.click(await key());
    expect(
      (await screen.findAllByText('A New Freeze Opened. Read Its Evidence First')).length
    ).toBeGreaterThan(0);
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(clears).toEqual([]);
  });

  it('promises nothing about counted chips when the alarm counted none', async () => {
    const byHand = frozen();
    byHand.freeze.automatic = false;
    answers = [{ ...byHand, evidence: null }];
    open();
    await key();
    writeReason('Checked: Horse top-up');
    fireEvent.click(await key());
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(confirmDialog.mock.calls[0]![0].message).toBe(
      'Buy-Ins, Payouts And Cashiers Start Again At Once.'
    );
  });

  it('tells anyone but the owner so, and offers no Unfreeze', async () => {
    answers = [{ ok: false, refused_reason: 'not_owner' }];
    open();
    expect(await screen.findByText('Owner Account Needed')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only The Owner Account Can Read Or End A Freeze. Sign Out, Then Sign In With The Owner Account'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unfreeze' })).toBeNull();
  });

  it('reads an empty answer without inventing a freeze, and names ledger words plainly', () => {
    expect(
      readMoneyFreeze({ ok: true, open: false, freeze: null, evidence: null, history: [] })
    ).toEqual({
      open: false,
      freeze: null,
      evidence: null,
      history: [],
    });
    expect(ledgerName('agent_send')).toBe('Agent Send');
  });

  it('only this desk can reach the clear', () => {
    // git grep: a plain recursive grep reads every picture in src (216 s on a busy Mac).
    const using = (needle: string) =>
      execFileSync('git', ['grep', '-lIF', '--untracked', needle, '--', 'src'], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .sort();
    expect(using(CLEAR)).toEqual(['src/services/moneyFreezeService.ts']);
    expect(using('clearMoneyFreeze')).toEqual([
      'src/pages/admin/MoneyFreezePage.tsx',
      'src/services/moneyFreezeService.ts',
    ]);
  }, 60_000);
});
