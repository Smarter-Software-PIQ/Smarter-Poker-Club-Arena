/**
 * LAW: Lightning pools are internal and are never shown to players.
 *
 * Dan, 2026-12-23 00:08 Central, verbatim: "remove any thing that displays any
 * thing about lightning pools. that was an internal thing, and not a forward
 * facing prompt for users. remove it completly."
 *
 * Gone: the lobby and home Prime Time banner (pool counts, hands per hour, wait
 * and both alert switches), the 5 PM peak-alert prompt and the other-pool button
 * at the table, the "Live Lightning Pools Running Now" list on the entry page,
 * the pool status word on the lobby card, the push alert that sent pool counts,
 * and the words "Lightning Pool" on every screen a player opens.
 *
 * The staff surfaces named in STAFF keep their pool readings.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: (_key: string, initial: unknown) => [initial, vi.fn()],
}));
vi.mock('../../src/lightning/lightningSessionApi', () => ({
  fetchLightningRecentHands: vi.fn(async () => []),
}));

import { LightningInPoolHud } from '../../src/components/lightning/LightningInPoolHud';

const root = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

const STAFF = [
  'src/pages/AdminDashboardPage.tsx',
  'src/lightning/lightningOperatorControls.ts',
  'src/lightning/lightningOperatorApi.ts',
  'src/config/clubOperationsNavigation.ts',
  'src/pages/club/',
];

function sources(dir = 'src'): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [path] : [];
  });
}

afterEach(() => cleanup());

describe('Lightning pools are never shown to players', () => {
  it('the table offers only the player their own controls', () => {
    render(
      <LightningInPoolHud
        poolSessionId="pool-session-1"
        autoTopUpEnabled={false}
        onToggleAutoTopUp={vi.fn()}
      />
    );
    const hud = screen.getByTestId('lightning-in-pool-hud');
    expect(hud.textContent).not.toMatch(/pool|peak|alert|playing/i);
    expect(hud.querySelectorAll('.lightning-hud__bar button')).toHaveLength(2);
  });

  it('no player-facing source says Lightning Pool or reads the prime-time feed', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(500);
    const offenders = files
      .filter((f) => !STAFF.some((s) => f.startsWith(s)))
      .filter((f) => {
        const raw = read(f);
        if (!/ightning|prime_time/.test(raw)) return false;
        return /Lightning Pools?\b|Peak Alert|One Pool, One Stream|fn_(set_)?lightning_prime_time|LightningPrimeTime/.test(
          stripComments(raw)
        );
      });
    expect(offenders).toEqual([]);
  });

  it('the banner and its feed are deleted', () => {
    for (const path of [
      'src/components/lobby/LightningPrimeTimeBanner.tsx',
      'src/components/lobby/LightningPrimeTimeBanner.css',
      'src/lightning/lightningPrimeTime.ts',
    ])
      expect(existsSync(resolve(root, path)), path).toBe(false);
  });

  it('the push alert job is retired and no later migration schedules it again', () => {
    const job = 'lightning-prime-time-live-alert-5m';
    expect(read('docs/attestation/cron-roster.tsv')).not.toMatch(new RegExp(`^${job}\\t`, 'm'));
    const dir = 'supabase/migrations';
    const retired = '20261223141500_lightning_pool_alerts_never_go_to_players.sql';
    expect(read(`${dir}/${retired}`)).toContain('PERFORM cron.unschedule(j.jobid)');
    const again = readdirSync(join(root, dir)).filter((f) => {
      if (f <= retired || !f.endsWith('.sql')) return false;
      const code = read(`${dir}/${f}`).replace(/--[^\n]*/g, '');
      return /cron\.schedule/.test(code) && code.includes('fn_lightning_prime_time_alert_send');
    });
    expect(again).toEqual([]);
  });
});
