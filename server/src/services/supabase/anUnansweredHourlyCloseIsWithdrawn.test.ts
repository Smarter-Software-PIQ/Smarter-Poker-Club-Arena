import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './client.js';
import { withdrawHourlyCashClose } from './cashHourlyTables.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const OP = '22222222-2222-4222-8222-222222222222';
const answer = (data: unknown, error: unknown = null) =>
  vi.spyOn(supabase, 'rpc').mockResolvedValue({ data, error } as never);
const withdrawn = {
  closed: false,
  reason: 'operation_withdrawn',
  table_id: TABLE,
  operation_id: OP,
};

afterEach(() => vi.restoreAllMocks());

describe('withdrawing an hourly close whose answer was lost', () => {
  it('names the table and the operation, and nothing else', async () => {
    const rpc = answer(withdrawn);
    expect(await withdrawHourlyCashClose(TABLE, OP)).toEqual(withdrawn);
    expect(rpc.mock.calls).toEqual([
      [
        'fn_cash_hourly_table_withdraw',
        {
          p_table_id: TABLE,
          p_operation_id: OP,
        },
      ],
    ]);
  });

  it.each(['PGRST202', '42883', '42P01'])(
    'answers null when the database cannot run it (%s)',
    async (code) => {
      answer(null, { code, message: 'no such function' });
      expect(await withdrawHourlyCashClose(TABLE, OP)).toBeNull();
    }
  );

  it.each(['42501', '57014', '55P03', 'P0001', ''])(
    'throws on any other refusal, so nothing is settled (%s)',
    async (code) => {
      answer(null, { code, message: 'refused' });
      await expect(withdrawHourlyCashClose(TABLE, OP)).rejects.toThrow('refused');
    }
  );

  it.each([
    ['another operation', { ...withdrawn, operation_id: TABLE }],
    ['another table', { ...withdrawn, table_id: OP }],
    ['no identity', { closed: false, reason: 'operation_withdrawn' }],
    ['nothing', null],
    ['a paid close with no departures', { closed: true, table_id: TABLE, operation_id: OP }],
  ])('refuses a receipt for %s', async (_name, data) => {
    answer(data);
    await expect(withdrawHourlyCashClose(TABLE, OP)).rejects.toThrow(/cash_hourly_/);
  });
});
