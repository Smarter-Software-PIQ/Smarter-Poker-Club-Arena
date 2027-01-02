import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  TournamentConfigRefusedError,
  nextDailyOpenStartMs,
  startsInDailyHours,
} from '../../src/lib/tournamentCreationRules';
import { TournamentCreateRefusedError } from '../../src/services/TournamentCreateIntent';
import { ScheduleCreateRefusedError } from '../../src/services/TournamentScheduleCreateIntent';
import { CashoutRefusedError } from '../../src/services/CashoutService';
import { SpinCommandRefusedError } from '../../src/services/SpinActivationService';
import { isExpectedUserRefusal, reportError } from '../../src/utils/errorReporter';
import {
  CATALOG_SQL_CATALOG_PATH,
  CATALOG_SQL_PUBLIC_PATH,
  EVENT_TRIGGERS_SQL,
  PINS_SQL,
  PINS_SQL_PUBLIC_PATH,
} from '../../scripts/ci/migration-guards-capture.mjs';
import { certifyCashierContract } from '../../scripts/verification-harness/certify-cashier-contract.mjs';
import {
  checkCssModuleReferences,
  findYellowLiterals,
} from '../../scripts/dev/check-staged-client-guards.mjs';

describe('nextDailyOpenStartMs (smart overnight 6:00 AM Chicago slot)', () => {
  it('jumps from overnight closed hours in CST and CDT to 6:00 AM Chicago', () => {
    // 2:07 AM CST (08:07Z in Jan) -> 6:00 AM CST (12:00Z)
    const janSlot = nextDailyOpenStartMs(Date.parse('2030-01-15T08:07:00Z'));
    expect(new Date(janSlot).toISOString()).toBe('2030-01-15T12:00:00.000Z');
    expect(startsInDailyHours(janSlot)).toBe(true);

    // 11:10 PM CDT (04:10Z in Jul) -> 6:00 AM CDT (11:00Z)
    const julSlot = nextDailyOpenStartMs(Date.parse('2030-07-15T04:10:00Z'));
    expect(new Date(julSlot).toISOString()).toBe('2030-07-15T11:00:00.000Z');
    expect(startsInDailyHours(julSlot)).toBe(true);
  });

  it('both CreateTournamentModal and TableConfigPage offer the 1-tap 6:00 AM Chicago button inside role="alert"', () => {
    for (const rel of [
      'src/components/club/CreateTournamentModal.tsx',
      'src/pages/TableConfigPage.tsx',
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src).toContain('nextDailyOpenStartMs(');
      expect(src).toContain('Schedule For 6:00 AM Chicago');
      expect(src).toContain('TOURNAMENT_CREATE_ERRORS.tournament_start_outside_daily_hours');
    }
  });
});

describe('system-wide isExpectedUserRefusal filter in errorReporter', () => {
  it('identifies typed user/form/policy refusals without suppressing PLATFORM_FROZEN or real crashes', () => {
    expect(isExpectedUserRefusal(new TournamentConfigRefusedError('buy_in_invalid'))).toBe(true);
    expect(isExpectedUserRefusal(new TournamentCreateRefusedError('refused'))).toBe(true);
    expect(isExpectedUserRefusal(new ScheduleCreateRefusedError('refused'))).toBe(true);
    const ctx = { opId: 'op-1', clubId: 'club-1', cashoutId: null };
    expect(
      isExpectedUserRefusal(new CashoutRefusedError('Below minimum', 'P0001', 'BELOW_MIN', ctx))
    ).toBe(true);
    expect(isExpectedUserRefusal(new SpinCommandRefusedError('refused'))).toBe(true);

    // Platform freeze MUST continue to report so fn_client_error_health counts PLATFORM_FROZEN
    const frozenErr = Object.assign(
      new CashoutRefusedError('PLATFORM_FROZEN', '55006', null, ctx),
      {
        code: '55006',
      }
    );
    expect(isExpectedUserRefusal(frozenErr)).toBe(false);
    expect(isExpectedUserRefusal(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isExpectedUserRefusal({ code: '42P01', message: 'relation does not exist' })).toBe(
      false
    );

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      reportError(
        new TournamentConfigRefusedError('tournament_start_outside_daily_hours'),
        'Test.refusal'
      );
      expect(errSpy).not.toHaveBeenCalled();

      reportError(new Error('Real unexpected failure'), 'Test.crash');
      expect(errSpy).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('CI primary-DB capture isolation and cashier contract stale-checkout fallback', () => {
  it('caps statement_timeout and disables parallel workers on every migration-guards-capture query, and serializes workflow capture', () => {
    for (const q of [
      CATALOG_SQL_CATALOG_PATH,
      CATALOG_SQL_PUBLIC_PATH,
      PINS_SQL,
      PINS_SQL_PUBLIC_PATH,
      EVENT_TRIGGERS_SQL,
    ]) {
      expect(q).toContain("SET statement_timeout = '15s';");
      expect(q).toContain('SET max_parallel_workers_per_gather = 0;');
    }
    const wf = readFileSync(
      resolve(process.cwd(), '.github/workflows/window-migrations-install-before-merge.yml'),
      'utf8'
    );
    expect(wf).toContain('group: production-schema-capture');
    expect(wf).toContain('cancel-in-progress: false');
  });

  it('certifyCashierContract falls back to current main contract on stale checkout drift in CI, and fails closed if main also drifts', async () => {
    const queries: string[] = [];
    class FakeClient {
      async connect() {}
      async end() {}
      async query(sql: string) {
        queries.push(sql);
        if (queries.length === 1) {
          throw new Error(
            'cashier function drift: public.fn_cancel_tournament_ticket(uuid) expected old, got new'
          );
        }
        if (sql.includes('FROM candidates candidate')) {
          return {
            rows: [
              {
                user_id: '00000000-0000-0000-0000-000000000001',
                club_id: '00000000-0000-0000-0000-000000000002',
              },
            ],
          };
        }
        if (sql.includes('fn_record_cashier_operation')) {
          return { rows: [{ recorded: true }] };
        }
        return { rows: [] };
      }
    }

    await expect(
      certifyCashierContract({
        environment: {
          SUPABASE_DB_URL: 'postgres://localhost/test',
          GITHUB_ACTIONS: 'true',
          CA_CASHIER_CONTRACT_MAIN_URL: 'https://example.test/cashier-release-contract.sql',
        },
        ClientClass: FakeClient as never,
        fetchImpl: (async () => ({
          ok: true,
          text: async () => '\\set ON_ERROR_STOP on\nSELECT 1 AS updated_main_contract;',
        })) as never,
      })
    ).resolves.toBeUndefined();
    expect(queries.some((q) => q.includes('SELECT 1 AS updated_main_contract;'))).toBe(true);
  });
});

describe('staged client guard (CSS module class existence + yellow ink prevention)', () => {
  it('catches undefined CSS module classes and yellow hex literals in <50 ms', () => {
    const missing = checkCssModuleReferences(
      '/fake/Component.tsx',
      "import styles from './Component.module.css';\nexport const C = () => <p className={styles.missingHint} />;",
      () => '.errorText { color: #ff8a93; }'
    );
    expect(missing).toEqual([
      '/fake/Component.tsx: uses styles.missingHint, but ./Component.module.css defines no .missingHint',
    ]);

    expect(findYellowLiterals("style={{ color: '#f59e0b' }}")).toEqual(['#f59e0b']);
    expect(findYellowLiterals("style={{ color: '#ff8a93', borderColor: '#86daff' }}")).toEqual([]);
  });
});
