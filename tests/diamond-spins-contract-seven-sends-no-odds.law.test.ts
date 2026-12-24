/**
 * LAW - from wheel contract 7 the odds never leave the server.
 *
 * The owner's rule and his words are in tests/diamond-spins-show-no-odds.law.test.ts
 * (2026-12-22): the odds are internal.
 *
 * Taking the words off the page (tests/diamond-spins-show-no-odds.law.test.ts)
 * left the numbers in every answer the browser received, and the functions that
 * hold them callable by any signed-in player. Two things stop that here. The
 * migration closes the functions to browsers and strips every odds key from
 * what a player is sent once contract 7 is live. And the recorded answers of
 * the real functions (tests/fixtures/diamond-spins-contract-7.json, written by
 * the private SQL run) carry none, at any depth. The third check, on a live
 * database, is in tests/sql/diamond-spins-contract-seven.sql.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const file = readdirSync(DIR).find((f) => f.includes('_diamond_spins_contract_seven_seals_'))!;
const sql = readFileSync(join(DIR, file), 'utf8');
const KEYS = [
  'weight',
  'weights',
  'weight_total',
  'probability',
  'eligible_ords',
  'spec_rtp',
  'realized_rtp',
  'hit_rate',
  'sd_chips',
  'chip_share',
  'diamond_share',
  'house_share',
  'crash_return_ppm',
];

describe('contract 7 sends no odds', () => {
  it('strips every odds key from what a player is sent', () => {
    const strip = sql.slice(sql.indexOf('CREATE FUNCTION public.fn_diamond_strip_odds'));
    const list = strip.slice(0, strip.indexOf('$$;'));
    for (const key of KEYS) expect(list).toContain(`'${key}'`);
  });

  it('passes every state a player reads through that one door', () => {
    for (const reader of [
      'fn_wheel_state_v2(uuid,bigint)',
      'fn_wheel_state(uuid)',
      'fn_wheel_welcome_state(uuid)',
      'fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',
      'fn_diamond_game_state(uuid,text)',
    ])
      expect(sql, reader).toContain(`'public.${reader}'`);
  });

  it('holds in the recorded answers of the real functions', () => {
    const recorded = JSON.parse(
      readFileSync(join(ROOT, 'tests/fixtures/diamond-spins-contract-7.json'), 'utf8')
    ) as Record<string, unknown>;
    expect(Object.keys(recorded).length).toBeGreaterThan(30);
    const found: string[] = [];
    const walk = (value: unknown, at: string) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, v] of Object.entries(value)) {
        if (KEYS.includes(key) && v !== null) found.push(`${at}.${key}`);
        walk(v, `${at}.${key}`);
      }
    };
    for (const [name, answer] of Object.entries(recorded)) walk(answer, name);
    expect(found).toEqual([]);
  });

  it('closes the functions that hold the odds to every browser role', () => {
    const acl = sql.slice(sql.indexOf('DO $acl$'));
    expect(acl).toMatch(/REVOKE/);
    for (const fn of ['fn_wheel_v6_weights', 'fn_diamond_spins_worst_played_return'])
      expect(sql).toContain(fn);
    expect(sql).toContain(
      "-- @live-proof: NOT has_function_privilege('authenticated','public.fn_wheel_v6_weights(smallint,text)','EXECUTE')"
    );
  });
});
