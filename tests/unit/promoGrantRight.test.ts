/**
 * The Grant Promo form is offered to the people fn_promo_disburse accepts, and
 * to nobody else (2026-12-22): every club admin saw it and was always refused.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { migrationCorpus } from '../helpers/migrationCorpus';

const rows = vi.hoisted(() => ({}) as Record<string, { data: unknown; error: unknown }>);
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const q: any = { maybeSingle: async () => rows[table] };
      q.select = q.eq = () => q;
      return q;
    },
  },
}));
import { readPromoGrantRight } from '../../src/services/promoGrantRight';

const club = (union_id: string | null, owner_id = 'owner') => ({
  data: { owner_id, union_id },
  error: null,
});
beforeEach(() => {
  rows.unions = { data: { owner_id: 'unionOwner' }, error: null };
});

it('a club on its own: its owner or co-owner, never an admin', async () => {
  rows.clubs = club(null);
  expect(await readPromoGrantRight('c', 'owner', 'member')).toBe(true);
  expect(await readPromoGrantRight('c', 'x', 'co_owner')).toBe(true);
  expect(await readPromoGrantRight('c', 'x', 'admin')).toBe(false);
});

it('a club in a union: only the union owner, whatever their club role', async () => {
  rows.clubs = club('u');
  expect(await readPromoGrantRight('c', 'unionOwner', 'admin')).toBe(true);
  expect(await readPromoGrantRight('c', 'owner', 'owner')).toBe(false);
  rows.unions = { data: null, error: null };
  expect(await readPromoGrantRight('c', 'owner', 'owner')).toBe(false);
});

it('a read that failed is not a refusal', async () => {
  rows.clubs = { data: null, error: new Error('down') };
  await expect(readPromoGrantRight('c', 'owner', 'owner')).rejects.toThrow('down');
});

it('the server still holds the rule this mirrors', () => {
  const sql = migrationCorpus()
    .filter((m) => m.sql.includes('FUNCTION public.fn_promo_disburse('))
    .at(-1)!.sql;
  expect(sql).toContain('Only The Union Owner May Disburse Union Promo');
  expect(sql).toMatch(
    /m\.role IN \('owner', ?'co_owner'\)\) THEN\s+RETURN[^;]*Only The Club Owner May Disburse Club Promo/
  );
});
