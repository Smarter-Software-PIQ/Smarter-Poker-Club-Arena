/**
 * EMPTY THE CLUB BANK (2027-01-01): the owner sees each amount and the cost before a control, types
 * the club's name, and is told what the database said. Nothing is offered that could not be read.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const { rpc, success } = vi.hoisted(() => ({ rpc: vi.fn(), success: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ success }) }));
import ClubBankPanel from '../../src/components/club/ClubBankPanel';

const FRESH = {
  applies: true,
  reason: null,
  club_name: 'River Club',
  bank: 99700,
  spins: 200,
  jackpot: 100,
  promo: 0,
  insurance: 0,
  total: 100000,
};
let state: unknown;
let answer: unknown;
beforeEach(() => {
  state = { data: FRESH, error: null };
  answer = { data: { success: true, chips_retired: 100000 }, error: null };
  success.mockReset();
  rpc.mockReset().mockImplementation(async (name: string) => {
    if (name === 'fn_club_bank_emptying_state') return state;
    state = { data: { ...FRESH, bank: 0, spins: 0, jackpot: 0, total: 0 }, error: null };
    return answer;
  });
});
const emptied = () => rpc.mock.calls.filter(([name]) => name === 'fn_club_empties_its_bank');

it('says what each place holds and what it costs, and asks for the name', async () => {
  render(<ClubBankPanel clubId="c" />);
  await screen.findByText('100,000.00');
  expect(screen.getByText(/Gone For Good/)).toBeTruthy();
  expect(screen.queryByText('Promo Wallet')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Empty The Club Bank' }));
  const go = screen.getByRole('button', { name: 'Empty It For Good' }) as HTMLButtonElement;
  await userEvent.type(screen.getByRole('textbox'), 'River{Enter}');
  expect(go.disabled).toBe(true);
  expect(emptied()).toHaveLength(0);
  await userEvent.type(screen.getByRole('textbox'), ' Club');
  await userEvent.dblClick(go);
  await screen.findByText(/This Club Is Empty/);
  expect(emptied()).toEqual([
    [
      'fn_club_empties_its_bank',
      {
        p_club_id: 'c',
        p_confirm_name: 'River Club',
        p_total: 100000,
        p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ],
  ]);
  expect(success).toHaveBeenCalledWith('The Club Bank Is Empty. 100,000.00 Chips Went Back.');
});

it('a refusal stays on the page, in the words of the database', async () => {
  answer = { data: { success: false, error: 'A Player Is Owed A Jackpot Share' }, error: null };
  render(<ClubBankPanel clubId="c" />);
  await userEvent.click(await screen.findByRole('button', { name: 'Empty The Club Bank' }));
  await userEvent.type(screen.getByRole('textbox'), 'River Club');
  rpc.mockImplementation(async (name: string) =>
    name === 'fn_club_bank_emptying_state' ? { data: FRESH, error: null } : answer
  );
  await userEvent.click(screen.getByRole('button', { name: 'Empty It For Good' }));
  expect((await screen.findByRole('alert')).textContent).toBe('A Player Is Owed A Jackpot Share');
  expect(success).not.toHaveBeenCalled();
});

const press = async () => {
  const box = screen.getByRole('textbox') as HTMLInputElement;
  if (!box.value) await userEvent.type(box, 'River Club');
  await userEvent.click(screen.getByRole('button', { name: 'Empty It For Good' }));
  await screen.findByRole('alert');
  return emptied().at(-1)![1] as { p_total: number; p_request_id: string };
};

it('a lost answer is asked about again, and never as a second request', async () => {
  rpc.mockImplementation(async (name: string) =>
    name === 'fn_club_bank_emptying_state' ? state : { data: null, error: new Error('network') }
  );
  render(<ClubBankPanel clubId="c" />);
  await userEvent.click(await screen.findByRole('button', { name: 'Empty The Club Bank' }));
  const first = await press();
  // Chips reached the bank in between: the same request still names the total it was about.
  state = { data: { ...FRESH, bank: 99730, total: 100030 }, error: null };
  await press();
  expect(emptied()).toHaveLength(2);
  expect(emptied()[1][1]).toEqual(first);
});

it('a total that changed is refused, shown, and confirmed again by name as a new request', async () => {
  const CHANGED = 'The Total Is Now 100,050.00 Chips, Not 100,000.00.';
  rpc.mockImplementation(async (name: string) => {
    if (name === 'fn_club_bank_emptying_state') return state;
    state = { data: { ...FRESH, bank: 99750, total: 100050 }, error: null };
    return { data: { success: false, total_changed: true, error: CHANGED }, error: null };
  });
  render(<ClubBankPanel clubId="c" />);
  await userEvent.click(await screen.findByRole('button', { name: 'Empty The Club Bank' }));
  const first = await press();
  expect(screen.getByRole('alert').textContent).toBe(CHANGED);
  await screen.findByText('100,050.00');
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  const again = await press();
  expect(again.p_total).toBe(100050);
  expect(again.p_request_id).not.toBe(first.p_request_id);
});

it.each([
  [
    'somebody still holds chips',
    { data: { ...FRESH, reason: 'Claim Them Back First.' }, error: null },
  ],
  ['the club is in a union', { data: { applies: false }, error: null }],
  ['the answer did not come', { data: null, error: new Error('down') }],
  ['an amount is missing', { data: { ...FRESH, bank: null }, error: null }],
])('no control is offered when %s', async (_why, next) => {
  state = next;
  render(<ClubBankPanel clubId="c" />);
  await waitFor(() => expect(rpc).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 20));
  expect(screen.queryByRole('button')).toBeNull();
});
