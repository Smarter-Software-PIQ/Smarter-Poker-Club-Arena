/**
 * LAW: EVERY LIVE SWITCH HAS VALID CONFIG, DECLARED ACTED RECEIPTS, EXPLICIT RUNTIME-LIST STATUS,
 * AND HUMAN-ONLY MEASURED PRIORS (Wave 4F, 2026-12-30).
 *
 * Enforces:
 *   1. Offline snapshot audit (`scripts/ops/horse-live-switch-config-audit.mjs`) agrees 100% with the
 *      live TypeScript `OPTION_SWITCH_REGISTRY`, `OPTION_SWITCH_OFF_ONLY`, and `OPTION_SWITCH_REFUSED`
 *      from `server/src/engine/HorseOptionSwitch.ts` and `COMPILED_RUNTIME_SETTINGS`.
 *   2. Every `on` / `on_shadow` option in `docs/horse-option-switch-state.json` is registered, is neither
 *      `off-only` nor `hard-forbidden`, carries declared acted receipts (or sits on the closed legacy
 *      exemption ceiling that may only shrink), and explicitly documents any empty runtime row/setting
 *      list (such as `omahaBlanketRowsOffInPlo45Cash`).
 *   3. Every people-measured prior table (`whose: 'people'` or `'people-answering'`) carries human-only
 *      provenance (`horseShare === 0`, or `null` only on grandfathered frozen pre-2026-12-20 tables;
 *      never `horseShare > 0`), and no new measured table fits mixed Horse+person pooled cells outside
 *      the closed grandfathered exemptions.
 */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPTION_SWITCH_NAMES,
  OPTION_SWITCH_NOT_A_SWITCH,
  OPTION_SWITCH_OFF_ONLY,
  OPTION_SWITCH_OFF_ONLY_NAMES,
  OPTION_SWITCH_REFUSED,
  optionSwitchOffOnly,
  optionSwitchRefusal,
} from '../server/src/engine/HorseOptionSwitch.js';
import { COMPILED_RUNTIME_SETTINGS } from '../server/src/engine/runtimeSettings/snapshot.js';
import {
  GRANDFATHERED_DECLARED_MIXED_TABLES,
  GRANDFATHERED_DECLARED_POOLED_TABLES,
  INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS,
  LEGACY_ACTED_RECEIPT_EXEMPTIONS,
  auditLiveSwitchConfigAndPriors,
  formatLiveSwitchAuditText,
  loadLiveSwitchAuditInputs,
} from '../scripts/ops/horse-live-switch-config-audit.mjs';

const ROOT = resolve(__dirname, '..');

/** Closed ceilings: these grandfathered exemptions may only shrink, never grow. */
const LEGACY_ACTED_EXEMPT_CEILING = 5;
const GRANDFATHERED_DECLARED_POOLED_CEILING = 4;
const GRANDFATHERED_DECLARED_MIXED_CEILING = 6;

describe('a live switch has valid config and human-only priors', () => {
  const inputs = loadLiveSwitchAuditInputs(ROOT);
  const report = auditLiveSwitchConfigAndPriors(inputs);

  it('the offline switch-config audit parser matches the authoritative TypeScript OPTION_SWITCH_REGISTRY', () => {
    expect([...inputs.registeredSwitchNames].sort()).toEqual([...OPTION_SWITCH_NAMES].sort());
    for (const name of Object.keys(OPTION_SWITCH_OFF_ONLY)) {
      expect(inputs.offOnlyNames.has(name), name).toBe(true);
    }
    for (const name of OPTION_SWITCH_OFF_ONLY_NAMES) {
      expect(inputs.isOffOnly(name), name).not.toBeNull();
    }
    for (const name of Object.keys(OPTION_SWITCH_REFUSED)) {
      expect(inputs.refusedNames.has(name), name).toBe(true);
      expect(optionSwitchRefusal(name), name).not.toBeNull();
    }
    for (const name of Object.keys(OPTION_SWITCH_NOT_A_SWITCH)) {
      expect(inputs.notASwitchNames.has(name), name).toBe(true);
    }
    expect(inputs.runtimeSettingValues).toEqual(COMPILED_RUNTIME_SETTINGS.values);
  });

  it('every live on/on_shadow option in docs/horse-option-switch-state.json passes registration, receipt, and runtime-list checks', () => {
    expect(report.violations, formatLiveSwitchAuditText(report)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.summary.liveOptionCount).toBeGreaterThan(50);

    // omahaBlanketRowsOffInPlo45Cash is live ON and its empty compiled-default runtime row list is cleanly surfaced
    const blanketStatus = report.runtimeListStatuses.find(
      (s: { option: string }) => s.option === 'omahaBlanketRowsOffInPlo45Cash'
    );
    expect(blanketStatus).toBeDefined();
    expect(blanketStatus).toMatchObject({
      option: 'omahaBlanketRowsOffInPlo45Cash',
      state: 'on',
      optsField: 'omahaBlanketRowsOffList',
      settingPrefix: 'horse.blanketRowOffInPlo45Cash.',
      requiresNonEmptyToAct: true,
      activeCount: 0,
      status: INTENTIONALLY_EMPTY_RUNTIME_LIST_OPTIONS.omahaBlanketRowsOffInPlo45Cash.status,
    });

    // Cross-check directly against TypeScript optionSwitchOffOnly & optionSwitchRefusal
    for (const [option, row] of Object.entries(
      inputs.switchState.rows as Record<string, { state: string }>
    )) {
      if (row.state !== 'on' && row.state !== 'on_shadow') continue;
      expect(OPTION_SWITCH_NAMES, option).toContain(option);
      expect(optionSwitchOffOnly(option), option).toBeNull();
      expect(optionSwitchRefusal(option), option).toBeNull();
    }
  });

  it('grandfathered exemption lists are bounded and never grow', () => {
    expect(Object.keys(LEGACY_ACTED_RECEIPT_EXEMPTIONS).length).toBeLessThanOrEqual(
      LEGACY_ACTED_EXEMPT_CEILING
    );
    expect(GRANDFATHERED_DECLARED_POOLED_TABLES.length).toBeLessThanOrEqual(
      GRANDFATHERED_DECLARED_POOLED_CEILING
    );
    expect(GRANDFATHERED_DECLARED_MIXED_TABLES.length).toBeLessThanOrEqual(
      GRANDFATHERED_DECLARED_MIXED_CEILING
    );
  });

  it('refuses unregistered, off-only, hard-forbidden, unreceipted, or empty-runtime-list live options', () => {
    // 1. Unregistered option marked on
    const withUnregistered = auditLiveSwitchConfigAndPriors({
      ...inputs,
      switchState: {
        ...inputs.switchState,
        rows: {
          ...inputs.switchState.rows,
          nonExistentGhostOption: { state: 'on', auditId: 999, changedAt: '2026-12-30T00:00:00Z' },
        },
      },
    });
    expect(withUnregistered.ok).toBe(false);
    expect(withUnregistered.violations.map((v: { category: string }) => v.category)).toContain(
      'unregistered_live_option'
    );

    // 2. Off-only option marked on
    const offOnlyCandidate = OPTION_SWITCH_OFF_ONLY_NAMES[0]!;
    const withOffOnly = auditLiveSwitchConfigAndPriors({
      ...inputs,
      switchState: {
        ...inputs.switchState,
        rows: {
          ...inputs.switchState.rows,
          [offOnlyCandidate]: { state: 'on', auditId: 999, changedAt: '2026-12-30T00:00:00Z' },
        },
      },
    });
    expect(withOffOnly.ok).toBe(false);
    expect(withOffOnly.violations.map((v: { category: string }) => v.category)).toContain(
      'off_only_live_option'
    );

    // 3. Hard-forbidden option marked on
    const refusedCandidate = Object.keys(OPTION_SWITCH_REFUSED)[0]!;
    const withForbidden = auditLiveSwitchConfigAndPriors({
      ...inputs,
      switchState: {
        ...inputs.switchState,
        rows: {
          ...inputs.switchState.rows,
          [refusedCandidate]: { state: 'on', auditId: 999, changedAt: '2026-12-30T00:00:00Z' },
        },
      },
    });
    expect(withForbidden.ok).toBe(false);
    expect(withForbidden.violations.map((v: { category: string }) => v.category)).toContain(
      'hard_forbidden_live_option'
    );

    // 4. Live option missing acted receipts (without legacy exemption)
    const unreceipted = auditLiveSwitchConfigAndPriors({
      ...inputs,
      legacyActedExemptions: {},
    });
    expect(unreceipted.ok).toBe(false);
    expect(unreceipted.violations.map((v: { category: string }) => v.category)).toContain(
      'missing_acted_receipts'
    );

    // 4b. Declared input option with non-empty handReceipts.ruleReceipts + actedReceipts.none satisfies receipt law
    expect(inputs.declaredInputRuleReceipts.holdemThinViewBandReadsThePlatformRecord).toMatchObject(
      {
        ruleReceipts: ['thin_view_band_read', 'thin_view_band_read_moved'],
      }
    );
    const withoutInputRuleReceipt = auditLiveSwitchConfigAndPriors({
      ...inputs,
      declaredInputRuleReceipts: {},
    });
    expect(
      withoutInputRuleReceipt.violations.some(
        (v: { category: string; option?: string }) =>
          v.category === 'missing_acted_receipts' &&
          v.option === 'holdemThinViewBandReadsThePlatformRecord'
      )
    ).toBe(true);

    // 5. Required runtime row/setting list empty without intentional exemption
    const emptyListUnexempted = auditLiveSwitchConfigAndPriors({
      ...inputs,
      intentionallyEmptyRuntimeLists: {},
    });
    expect(emptyListUnexempted.ok).toBe(false);
    expect(
      emptyListUnexempted.violations.some(
        (v: { category: string; option?: string }) =>
          v.category === 'empty_runtime_setting_list' &&
          v.option === 'omahaBlanketRowsOffInPlo45Cash'
      )
    ).toBe(true);
  });

  it('enforces human-only provenance on people tables and forbids mixed Horse+person pooling on new tables', () => {
    const validPeopleRecord = {
      options: ['holdemFlopTurnClosingRaiseCallIsPriced'],
      whose: 'people',
      measures: 'human-only closing raise range measured strictly on people hands',
      fitWindow: { from: '2026-12-01', to: '2026-12-20', recorded: 'table source header' },
      horseShare: 0,
      playChangedBy: [],
    };

    // Valid new human-only table passes
    const cleanNewPeople = auditLiveSwitchConfigAndPriors({
      ...inputs,
      declaredTables: {
        ...inputs.declaredTables,
        'src/engine/HorseSyntheticHumanOnlyPrior.json': validPeopleRecord,
      },
    });
    expect(cleanNewPeople.ok).toBe(true);

    // People table contaminated with Horse rows (horseShare > 0) fails
    const contaminatedPeople = auditLiveSwitchConfigAndPriors({
      ...inputs,
      declaredTables: {
        ...inputs.declaredTables,
        'src/engine/HorseSyntheticContaminatedPeoplePrior.json': {
          ...validPeopleRecord,
          horseShare: 0.25,
        },
      },
    });
    expect(contaminatedPeople.ok).toBe(false);
    expect(contaminatedPeople.violations.map((v: { category: string }) => v.category)).toContain(
      'contaminated_people_table'
    );

    // New declared pooled table (Horse + person mixed in same cells) fails
    const newPooled = auditLiveSwitchConfigAndPriors({
      ...inputs,
      declaredTables: {
        ...inputs.declaredTables,
        'src/engine/HorseSyntheticNewPooledPrior.json': {
          ...validPeopleRecord,
          whose: 'pooled',
          horseShare: 0.91,
          playChangedBy: ['^holdem'],
        },
      },
    });
    expect(newPooled.ok).toBe(false);
    expect(newPooled.violations.map((v: { category: string }) => v.category)).toContain(
      'forbidden_new_pooled_table'
    );

    // New declared mixed table with a pooled part fails
    const newMixedPooled = auditLiveSwitchConfigAndPriors({
      ...inputs,
      declaredTables: {
        ...inputs.declaredTables,
        'src/engine/HorseSyntheticMixedWithPooledPart.data.ts': {
          ...validPeopleRecord,
          whose: 'mixed',
          horseShare: 0.8,
          playChangedBy: ['^holdem'],
          parts: [
            { what: 'people preflop open answers kept separate', whose: 'people' },
            { what: 'pooled Horse and person 3-bet cells', whose: 'pooled' },
          ],
        },
      },
    });
    expect(newMixedPooled.ok).toBe(false);
    expect(newMixedPooled.violations.map((v: { category: string }) => v.category)).toContain(
      'forbidden_new_mixed_pooled_part'
    );
  });
});
