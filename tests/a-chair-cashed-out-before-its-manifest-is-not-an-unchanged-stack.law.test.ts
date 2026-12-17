import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-12-17, Midway week 2026-12-14..2026-12-21: hand abb9d0c5 #62649848 was
// dealt to a horse whose cashout committed 20 s late. The unchanged-stack proof
// answered "proven" although the chips had left the felt. This law pins that a
// cashout before the manifest is never "unchanged", and that such a chair is
// accepted only as its own class, from its cashout and late-settlement rows.
const root = resolve(__dirname, '..');
const migration = readFileSync(
  resolve(
    root,
    'supabase/migrations/20261217185144_a_chair_cashed_out_before_its_manifest_is_not_an_unchanged_s.sql'
  ),
  'utf8'
);
const engineBase = readFileSync(resolve(root, 'server/src/engine/ServerTableEngineBase.ts'), 'utf8');

describe('a chair cashed out before its manifest is not an unchanged stack', () => {
  it('is one transaction guarded on the exact live preimage, with anchored edits only', () => {
    expect(migration.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(migration.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(migration).toContain("SET LOCAL lock_timeout='3s'");
    expect(migration).toContain("SET LOCAL statement_timeout='10s'");
    expect(migration).toContain('80a4d9307b599fecc5f16874a61f6304');
    expect(migration).toContain('ffdd9ff72d8ce00ebb217b1e1a6b8b92');
    expect(migration).toContain('ec523b40c04929ac5bb8d46dbf0bce87');
    expect(migration).toContain('DEPARTED_CHAIR_PROOF_ANCHOR_CHANGED');
    expect(migration).toContain('DEPARTED_CHAIR_PROOF_AUTHORITY_CHANGED');
    expect(migration).toContain('DEPARTED_CHAIR_RESOLVER_AUTHORITY_CHANGED');
    expect(migration).not.toMatch(/CREATE(?: OR REPLACE)? FUNCTION public\./);
  });

  it('refuses unless the cashout, its ledger row and the late settlement are all on the rows', () => {
    expect(migration).toContain('public.seat_cashout_receipts');
    expect(migration).toContain('v_cash.created_at<=m.captured_at');
    expect(migration).toContain('v_cash.created_at<=prev_at');
    expect(migration).toContain("''table_cashout''");
    expect(migration).toContain("split_part(l.idempotency_key,'':'',1)=''late_seat_settle''");
    expect(migration).toContain('OR v_after<v_before');
    expect(migration).toContain('departed_chair_cashout_unproven');
    expect(migration).toContain('departed_chair_dealt_after_cashout_settled_late');
  });

  it('never writes money, outcomes or evidence; only the hash-bound resolver records the hand', () => {
    expect(migration).not.toMatch(
      /\b(?:UPDATE|DELETE FROM|INSERT INTO)\s+public\.(?:chip_ledger|player_wallets|club_members|table_seats|union_pnl_cash_outcomes|cash_hand_provenance_receipts|cash_hand_participant_manifests|union_pnl_cash_outcome_resolutions)\b/i
    );
    expect(migration).toContain(
      "public.fn_union_pnl_resolve_original_unchanged_stack('abb9d0c5-b256-4441-b28d-6d10c950a2e5'::uuid,62649848"
    );
    expect(migration).toContain('DEPARTED_CHAIR_EXISTING_CERTIFICATE_CHANGED');
    expect(migration).toContain('DEPARTED_CHAIR_HAND_NOT_ACCEPTED');
  });

  it('keeps the engine door closed: an unconfirmed cashout quarantines its chair from the next deal', () => {
    expect(engineBase).toContain('UNCONFIRMED_CASHOUT_QUARANTINE_MS = 35_000');
    expect(engineBase).toContain('markCashoutOutcomeUnconfirmed');
  });
});
