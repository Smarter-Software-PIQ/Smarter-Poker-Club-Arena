import { describe, expect, it } from 'vitest';
import {
  MESSENGER_CHIPS,
  runMessengerChipsCase,
} from '../../scripts/ci/standalone-club-messenger-case.mjs';

const CLUB = 'club';
const [owner, A, B] = ['owner', 'a', 'b'].map((userId) => ({ userId, token: userId }));
type Args = Record<string, unknown>;
type Fault = 'double' | 'lost' | 'leak' | 'offered' | 'dies';

/** A club with its doors, working or with one fault. */
const world = (fault?: Fault) => {
  const books = { bank: 10000, b: 800 };
  const done = new Map<unknown, Args>();
  const steps: Array<[string, boolean]> = [];
  const move = (door: string, args: Args) => {
    const prior = done.get(args.p_op_id);
    if (prior && fault !== 'double') return { ...prior, replayed: true };
    const amount = Math.round(Number(args.p_amount) * 100);
    const into = door === 'fn_club_bank_send' ? 1 : -1;
    books.bank -= into * amount;
    books.b += into * amount - (fault === 'leak' && into > 0 ? 1 : 0);
    const receipt = { success: true, replayed: false, transaction_id: `t${done.size}` };
    done.set(args.p_op_id, receipt);
    return receipt;
  };
  const rpc = async (token: string, door: string, args: Args) => {
    const reply = (body: unknown) => ({ status: 200, body });
    if (door === 'fn_messenger_chip_clubs')
      return reply(
        token === 'owner' || fault === 'offered' ? [{ club_id: CLUB, role: 'owner' }] : []
      );
    if (token !== 'owner') return reply({ success: false, error: 'Not Active' });
    if (fault === 'dies' && door === 'fn_club_bank_send' && done.size) throw Error('line dropped');
    const receipt = move(door, args);
    return reply(
      fault === 'lost' && door !== 'fn_club_bank_send' ? { success: false, error: 'no' } : receipt
    );
  };
  const svc = async (path: string) =>
    path.startsWith('clubs')
      ? [{ chip_treasury: books.bank / 100 }]
      : [{ chip_balance: books.b / 100 }];
  const step = (name: string, ok: boolean) => void steps.push([name, ok]);
  return {
    books,
    steps,
    run: () => runMessengerChipsCase({ clubId: CLUB, players: { owner, A, B }, svc, rpc, step }),
  };
};

describe('the messenger chips part of the club certificate', () => {
  it('sends 0.05 and takes it back, and every chip is where it was', async () => {
    const { books, steps, run } = world();
    await run();
    expect(MESSENGER_CHIPS).toBe(0.05);
    expect(steps).toHaveLength(4);
    expect(steps.every(([, ok]) => ok)).toBe(true);
    expect(books).toEqual({ bank: 10000, b: 800 });
  });

  it.each<[Fault, RegExp]>([
    ['offered', /offers the club/],
    ['double', /sent a player chips, once/],
    ['leak', /sent a player chips, once/],
    ['lost', /took them back/],
  ])('fails when the doors are %s', async (fault, named) => {
    const { steps, run } = world(fault);
    await run();
    expect(steps.filter(([, ok]) => !ok).map(([name]) => name)[0]).toMatch(named);
  });

  it('takes the chips back when it dies after the send', async () => {
    const { books, run } = world('dies');
    await expect(run()).rejects.toThrow('line dropped');
    expect(books).toEqual({ bank: 10000, b: 800 });
  });
});
