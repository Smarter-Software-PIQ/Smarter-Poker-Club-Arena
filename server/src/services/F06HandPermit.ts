import { bindTournamentDataAuthority } from './supabase/dataActorContext.js';
import { observeCurrentEngineWriter } from './F06EngineWriterCapture.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
export type F06Rpc = (
  name: string,
  input: Record<string, unknown>
) => Promise<{ data: unknown; error: unknown }>;
export interface F06HandIdentity {
  tournament_id: string;
  lease_generation: string;
  table_id: string;
  lifecycle: string;
  permit_id: string;
  hand_number: string;
  custody_id: string;
}
export interface F06TerminationReceipt extends F06HandIdentity {
  schema_version: 1;
  evidence_id: string;
  process_boot_id: string;
  engine_generation: string;
  key_id: string;
  outcome: 'never_started';
  signature: string;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function identity(input: F06HandIdentity): Readonly<F06HandIdentity> {
  for (const key of [
    'tournament_id',
    'lease_generation',
    'table_id',
    'permit_id',
    'custody_id',
  ] as const)
    if (!uuid.test(input[key])) throw new Error('f06_identity_invalid');
  for (const key of ['lifecycle', 'hand_number'] as const)
    if (
      typeof input[key] !== 'string' ||
      !/^(0|[1-9][0-9]{0,18})$/.test(input[key]) ||
      BigInt(input[key]) > 9223372036854775807n
    )
      throw new Error('f06_bigint_invalid');
  return Object.freeze({ ...input });
}
function payload(r: Omit<F06TerminationReceipt, 'signature'>): string {
  return JSON.stringify([
    r.schema_version,
    r.evidence_id,
    r.tournament_id,
    r.lease_generation,
    r.table_id,
    r.lifecycle,
    r.permit_id,
    r.hand_number,
    r.custody_id,
    r.process_boot_id,
    r.engine_generation,
    r.key_id,
    r.outcome,
  ]);
}
/** The delegated key must be provisioned/registered by SQL's trusted custody
 * authority, scoped to this boot, engine and exact permit. Signing is NOT
 * durability: finish_hand may use evidence_id only after SQL stores/verifies it. */
export class F06HandPermit {
  readonly binding: Readonly<F06HandIdentity>;
  private phase: 'new' | 'reserved' | 'unknown' | 'attempted' | 'terminated' | 'number_refused' =
    'new';
  private receipt: Readonly<F06TerminationReceipt> | null = null;
  private originalRetentionAwaitingStart = false;
  private drainedWithoutStart = false;
  private durableCustodyEvidence: string | null = null;
  private stagedAcceptedReceipt: { evidenceId: string; row: Record<string, unknown> } | null = null;
  private fusedBeginEnabled = false;
  private fusedBeginPending = false;
  private fusedNoDbRowCommitted = false;
  private fusedPreInsertRefusal: string | null = null;
  private onFusedFallback?: () => void;
  private readonly writerGeneration: string;
  constructor(
    input: F06HandIdentity,
    private readonly rpc: F06Rpc,
    private readonly current: () => boolean,
    private readonly startAllowed: () => boolean = current,
    recoveredWriterGeneration?: string
  ) {
    this.binding = identity(input);
    this.writerGeneration = recoveredWriterGeneration ?? this.binding.lease_generation;
    if (!uuid.test(this.writerGeneration)) throw new Error('f06_identity_invalid');
    this.rpc = bindTournamentDataAuthority(
      { tournamentId: this.binding.tournament_id, leaseGeneration: this.writerGeneration },
      rpc
    );
    // The original identity never changes. SQL's current-lease claim must
    // already have proved custody before this adapter is installed. A claimed
    // hand cannot reserve another number, start again, or become never_started.
    if (recoveredWriterGeneration !== undefined) this.phase = 'attempted';
  }
  recoveryState(): string {
    return this.phase;
  }
  writerGenerationForAcceptedFinish(): string {
    return this.writerGeneration;
  }
  /**
   * Opt-in fused F06 deal mode (Prime-Time Phase 6): defers `fn_f06_begin_hand`
   * until `seq = 0` retention and executes both inside one database transaction
   * via `fn_f06_begin_and_retain_hand`, with automatic PGRST202/PGRST203/42883
   * fallback to `fn_f06_begin_hand` + `fn_f06_retain_hand_continuation`.
   */
  enableFusedBeginAndRetain(onFallback?: () => void): this {
    if (this.phase === 'new') {
      this.fusedBeginEnabled = true;
      this.onFusedFallback = onFallback;
    }
    return this;
  }
  hasPendingFusedBegin(): boolean {
    return this.fusedBeginPending;
  }
  wasFusedPreInsertBeginRefusal(): boolean {
    return this.fusedPreInsertRefusal !== null;
  }
  /** Why SQL refused this fused hand before any row, or null when it did not. */
  fusedPreInsertReason(): string | null {
    return this.fusedPreInsertRefusal;
  }
  wasFusedNoDbRowCommitted(): boolean {
    return this.fusedNoDbRowCommitted;
  }
  stageCombinedAcceptedReceipt(evidenceId: string, row: unknown): void {
    if (!uuid.test(evidenceId) || !row || typeof row !== 'object' || Array.isArray(row)) {
      this.stagedAcceptedReceipt = null;
      return;
    }
    this.stagedAcceptedReceipt = { evidenceId, row: row as Record<string, unknown> };
  }
  private reserveInFlight = false;
  async reserve(): Promise<void> {
    if (this.reserveInFlight) throw new Error('f06_begin_in_flight');
    this.reserveInFlight = true;
    try {
      await this.reserveOriginal();
    } finally {
      this.reserveInFlight = false;
    }
  }
  private async reserveOriginal(): Promise<void> {
    if (this.phase === 'reserved') {
      if (!this.current()) throw new Error('f06_owner_changed');
      return;
    }
    if (this.phase !== 'new' && this.phase !== 'unknown') throw new Error('f06_permit_consumed');
    if (!this.current()) throw new Error('f06_owner_changed');
    if (this.fusedBeginEnabled && this.phase === 'new') {
      this.fusedBeginPending = true;
      this.fusedNoDbRowCommitted = false;
      this.fusedPreInsertRefusal = null;
      this.phase = 'reserved';
      return;
    }
    this.phase = 'unknown';
    const b = this.binding;
    const result = await this.rpc(
      'fn_f06_begin_hand',
      Object.fromEntries(Object.entries(b).map(([k, v]) => ['p_' + k, v]))
    );
    if (!this.current() || this.phase !== 'unknown') throw new Error('f06_owner_changed');
    const r = result.data as Record<string, unknown> | null;
    if (!result.error && r?.ok === false && r.reason === 'hand_number_already_used') {
      this.phase = 'number_refused';
      this.beginRefusal = 'hand_number_already_used';
      throw new Error('f06_hand_number_already_used');
    }
    /* A REFUSAL THAT NAMES ITS REASON PROVES THERE IS NO PERMIT (hand delay,
       2026-11-18). fn_f06_begin_hand answers an existing permit_id with that
       row (to_jsonb of the permit, which has no `reason` column), and returns
       every `reason` - diamond_arena_closed, permit_released_absent,
       source_excluded, hand_permit_unresolved, operator_abort_stopped - from
       the same transaction BEFORE its INSERT, after taking this table's lane
       row lock (fn_ca_f06_share_table_lane), so a lost earlier call with the
       same permit_id has either committed (and is FOUND) or never inserted.
       Leaving such a refusal `unknown` made the next attempt replay the same
       begin, get the same refusal and throw again: a table refused for a
       break's source exclusion looped on its error backoff instead of
       allocating fresh and reading the exclusion. The permit is known absent;
       the slot is free and the next attempt starts over. */
    if (
      !result.error &&
      r?.ok === false &&
      typeof r.reason === 'string' &&
      F06HandPermit.PRE_INSERT_REFUSALS.has(r.reason) &&
      r.permit_id === undefined
    ) {
      this.phase = 'number_refused';
      this.beginRefusal = r.reason;
      throw new Error('f06_begin_refused:' + r.reason);
    }
    if (
      result.error ||
      !r ||
      r.ok !== true ||
      r.tournament_id !== b.tournament_id ||
      r.generation !== b.lease_generation ||
      r.custody_id !== b.custody_id ||
      r.permit_id !== b.permit_id ||
      r.table_id !== b.table_id ||
      r.lifecycle !== b.lifecycle ||
      r.hand_number !== b.hand_number ||
      r.state !== 'reserved'
    )
      throw new Error('f06_permit_unproven', result.error ? { cause: result.error } : undefined);
    this.phase = 'reserved';
  }
  /** Every reason fn_f06_begin_hand returns before it inserts a permit. */
  static readonly PRE_INSERT_REFUSALS: ReadonlySet<string> = new Set([
    'hand_number_already_used',
    'diamond_arena_closed',
    'permit_released_absent',
    'source_excluded',
    'hand_permit_unresolved',
    'operator_abort_stopped',
  ]);
  private beginRefusal: string | null = null;
  /** SQL proved no permit row exists for this permit_id: the slot is free. */
  knownNumberRefusal(): boolean {
    return this.phase === 'number_refused';
  }
  /** The reason SQL gave for refusing this begin, when it gave one. */
  refusedBecause(): string | null {
    return this.beginRefusal;
  }
  private static isMissingFusedBeginRpcError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = String((error as { code?: unknown }).code ?? '').trim();
    const message = String((error as { message?: unknown }).message ?? '');
    return (
      code === 'PGRST202' ||
      code === 'PGRST203' ||
      code === '42883' ||
      /Could not find the function.*fn_f06_begin_and_retain_hand/i.test(message) ||
      /function.*fn_f06_begin_and_retain_hand.*does not exist/i.test(message)
    );
  }
  private isValidReservedBeginReceipt(r: Record<string, unknown> | null): boolean {
    const b = this.binding;
    return (
      !!r &&
      r.ok === true &&
      r.tournament_id === b.tournament_id &&
      r.generation === b.lease_generation &&
      r.custody_id === b.custody_id &&
      r.permit_id === b.permit_id &&
      r.table_id === b.table_id &&
      r.lifecycle === b.lifecycle &&
      r.hand_number === b.hand_number &&
      r.state === 'reserved'
    );
  }
  /**
   * A 55000 says this copy saved nothing. These two say it because the hand is
   * already there: an earlier copy saved it and its answer was lost. Read as
   * "no hand", the hand stayed open and every later one was refused for ever
   * (2026-12-26). Its owner is the successor generation, as for any save whose
   * outcome is unknown.
   */
  private static saysTheHandExists(error: unknown): boolean {
    const message = String((error as { message?: unknown } | null)?.message ?? '');
    return /HAND_CONTINUATION_(SEQUENCE_CHANGED|ORIGINAL_UNPROVEN)/.test(message);
  }
  async executeFusedBeginAndSeq0(
    writerGeneration: string,
    payloadText: string,
    sha256: string,
    stillCurrent: () => boolean,
    seq1?: { payloadText: string; sha256: string }
  ): Promise<
    | { status: 'ok' }
    | { status: 'fallback_to_seq0' }
    | { status: 'refused_no_row'; sqlstate: string; preInsertReason?: string }
    | { status: 'error'; error: unknown; receiptReason?: string }
  > {
    if (!this.current() || !stillCurrent()) {
      return { status: 'error', error: null, receiptReason: 'owner_changed' };
    }
    const b = this.binding;
    const result = await this.rpc('fn_f06_begin_and_retain_hand', {
      p_tournament_id: b.tournament_id,
      p_lease_generation: writerGeneration,
      p_table_id: b.table_id,
      p_lifecycle: b.lifecycle,
      p_permit_id: b.permit_id,
      p_hand_number: b.hand_number,
      p_custody_id: b.custody_id,
      p_seq0_payload: payloadText,
      p_seq0_sha256: sha256,
      p_seq1_payload: seq1 ? seq1.payloadText : null,
      p_seq1_sha256: seq1 ? seq1.sha256 : null,
    });
    if (!this.current() || !stillCurrent()) {
      return { status: 'error', error: null, receiptReason: 'owner_changed' };
    }
    if (result.error) {
      if (F06HandPermit.isMissingFusedBeginRpcError(result.error)) {
        this.onFusedFallback?.();
        const beginRes = await this.rpc(
          'fn_f06_begin_hand',
          Object.fromEntries(Object.entries(b).map(([k, v]) => ['p_' + k, v]))
        );
        if (!this.current() || !stillCurrent()) {
          return { status: 'error', error: null, receiptReason: 'owner_changed' };
        }
        const br = beginRes.data as Record<string, unknown> | null;
        if (
          !beginRes.error &&
          br?.ok === false &&
          typeof br.reason === 'string' &&
          F06HandPermit.PRE_INSERT_REFUSALS.has(br.reason) &&
          br.permit_id === undefined
        ) {
          this.fusedBeginPending = false;
          this.fusedNoDbRowCommitted = true;
          this.fusedPreInsertRefusal = br.reason;
          this.beginRefusal = br.reason;
          return { status: 'refused_no_row', sqlstate: '55000', preInsertReason: br.reason };
        }
        if (beginRes.error || !this.isValidReservedBeginReceipt(br)) {
          return {
            status: 'error',
            error: beginRes.error,
            receiptReason: beginRes.error ? undefined : 'receipt_begin_fallback_unproven',
          };
        }
        this.fusedBeginPending = false;
        this.fusedNoDbRowCommitted = false;
        return { status: 'fallback_to_seq0' };
      }
      const code = String((result.error as { code?: unknown }).code ?? '');
      if (code === '55000' && !F06HandPermit.saysTheHandExists(result.error)) {
        this.fusedBeginPending = false;
        this.fusedNoDbRowCommitted = true;
        return { status: 'refused_no_row', sqlstate: '55000' };
      }
      return { status: 'error', error: result.error };
    }
    const row = result.data as Record<string, unknown> | null;
    if (!row) return { status: 'error', error: null, receiptReason: 'receipt_missing' };
    if (row.ok === false && row.stage === 'begin_hand') {
      const beginRow = row.begin as Record<string, unknown> | null;
      const reason = typeof row.reason === 'string' ? row.reason : undefined;
      if (
        reason &&
        F06HandPermit.PRE_INSERT_REFUSALS.has(reason) &&
        (!beginRow || beginRow.permit_id === undefined)
      ) {
        this.fusedBeginPending = false;
        this.fusedNoDbRowCommitted = true;
        this.fusedPreInsertRefusal = reason;
        this.beginRefusal = reason;
        return { status: 'refused_no_row', sqlstate: '55000', preInsertReason: reason };
      }
      return { status: 'error', error: null, receiptReason: 'receipt_not_ok' };
    }
    if (row.ok !== true) return { status: 'error', error: null, receiptReason: 'receipt_not_ok' };
    const begin = row.begin as Record<string, unknown> | null;
    const seq0 = row.seq0 as Record<string, unknown> | null;
    if (!this.isValidReservedBeginReceipt(begin)) {
      return { status: 'error', error: null, receiptReason: 'receipt_begin_unproven' };
    }
    if (!seq0 || seq0.ok !== true) {
      return { status: 'error', error: null, receiptReason: 'receipt_not_ok' };
    }
    if (seq0.table_id !== b.table_id) {
      return { status: 'error', error: null, receiptReason: 'receipt_table_id' };
    }
    if (seq0.hand_number !== b.hand_number) {
      return { status: 'error', error: null, receiptReason: 'receipt_hand_number' };
    }
    if (seq0.sequence !== '0') {
      return { status: 'error', error: null, receiptReason: 'receipt_sequence' };
    }
    if (seq0.sha256 !== sha256) {
      return { status: 'error', error: null, receiptReason: 'receipt_sha256' };
    }
    if (seq0.writer_generation !== writerGeneration) {
      return { status: 'error', error: null, receiptReason: 'receipt_writer_generation' };
    }
    if (seq1) {
      const seq1Row = row.seq1 as Record<string, unknown> | null;
      if (!seq1Row || seq1Row.ok !== true) {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_not_ok' };
      }
      if (seq1Row.table_id !== b.table_id) {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_table_id' };
      }
      if (seq1Row.hand_number !== b.hand_number) {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_hand_number' };
      }
      if (seq1Row.sequence !== '1') {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_sequence' };
      }
      if (seq1Row.sha256 !== seq1.sha256) {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_sha256' };
      }
      if (seq1Row.writer_generation !== writerGeneration) {
        return { status: 'error', error: null, receiptReason: 'receipt_seq1_writer_generation' };
      }
    }
    this.fusedBeginPending = false;
    this.fusedNoDbRowCommitted = false;
    return { status: 'ok' };
  }
  async drainNeverStarted(stop: () => Promise<void>, released: () => boolean): Promise<void> {
    if (this.phase === 'attempted') throw new Error('f06_hand_may_have_started');
    this.phase = 'terminated';
    await stop();
    if (!released() || !this.current()) throw new Error('f06_termination_unproven');
    this.drainedWithoutStart = true;
  }
  async finishNeverStartedWithCustody(
    expected: { break_id: string; custody_id: string; revision: string },
    claim: () => Promise<unknown>
  ): Promise<void> {
    if (!this.drainedWithoutStart || this.phase !== 'terminated' || !this.current())
      throw new Error('f06_original_no_start_unproven');
    const row = (await claim()) as Record<string, unknown> | null;
    const b = this.binding;
    if (
      !this.current() ||
      !row ||
      row.ok !== true ||
      row.state !== 'park_requested' ||
      row.break_id !== expected.break_id ||
      row.custody_id !== expected.custody_id ||
      row.revision !== expected.revision ||
      row.custody_generation !== b.lease_generation ||
      row.tournament_id !== b.tournament_id ||
      row.source_table_id !== b.table_id ||
      row.lifecycle !== b.lifecycle
    )
      throw new Error('f06_original_custody_unproven');
    if (
      !/^[1-9][0-9]{0,18}$/.test(expected.revision) ||
      BigInt(expected.revision) > 9223372036854775807n
    )
      throw new Error('f06_custody_revision_invalid');
    this.durableCustodyEvidence = expected.custody_id;
    await this.finish('never_started', expected.custody_id);
  }
  /** Proposed Accounting exact-original adapter; not a claim of installation.
   * Covers committed/absent/delayed original BEGIN only after positive local drain. */
  async finishOriginalNeverStartedWithCustody(
    expected: { break_id: string; custody_id: string; revision: string },
    claim: () => Promise<unknown>
  ): Promise<void> {
    if (!this.drainedWithoutStart || this.phase !== 'terminated' || !this.current())
      throw new Error('f06_original_no_start_unproven');
    const row = (await claim()) as Record<string, unknown> | null;
    const b = this.binding;
    if (
      !this.current() ||
      !row ||
      row.ok !== true ||
      row.state !== 'park_requested' ||
      row.break_id !== expected.break_id ||
      row.custody_id !== expected.custody_id ||
      row.revision !== expected.revision ||
      row.custody_generation !== b.lease_generation ||
      row.tournament_id !== b.tournament_id ||
      row.source_table_id !== b.table_id ||
      row.lifecycle !== b.lifecycle ||
      !uuid.test(expected.break_id) ||
      !uuid.test(expected.custody_id) ||
      !/^[1-9][0-9]{0,18}$/.test(expected.revision) ||
      BigInt(expected.revision) > 9223372036854775807n
    )
      throw new Error('f06_original_custody_unproven');
    const validResponse = (value: unknown) => {
      const r = value as Record<string, unknown> | null;
      return (
        !!r &&
        r.ok === true &&
        r.state === 'never_started' &&
        r.tournament_id === b.tournament_id &&
        r.table_id === b.table_id &&
        r.permit_id === b.permit_id &&
        r.lifecycle === b.lifecycle &&
        r.hand_number === b.hand_number &&
        r.custody_id === b.custody_id &&
        r.generation === b.lease_generation &&
        r.evidence_id === expected.custody_id
      );
    };
    const result = await observeCurrentEngineWriter(
      'permit-finish',
      JSON.stringify({
        ...b,
        retirementBreakId: expected.break_id,
        parkCustodyId: expected.custody_id,
        parkRevision: expected.revision,
        kind: 'raw-no-start',
      }),
      () =>
        this.rpc('fn_f06_finish_original_no_start', {
          p_tournament_id: b.tournament_id,
          p_lease_generation: b.lease_generation,
          p_table_id: b.table_id,
          p_lifecycle: b.lifecycle,
          p_permit_id: b.permit_id,
          p_hand_number: b.hand_number,
          p_original_custody_id: b.custody_id,
          p_break_id: expected.break_id,
          p_park_custody_id: expected.custody_id,
          p_park_revision: expected.revision,
        }),
      (value) => !!value.error || !validResponse(value.data)
    );
    const r = result.data as Record<string, unknown> | null;
    if (
      !this.current() ||
      result.error ||
      !r ||
      r.ok !== true ||
      r.state !== 'never_started' ||
      r.tournament_id !== b.tournament_id ||
      r.table_id !== b.table_id ||
      r.permit_id !== b.permit_id ||
      r.lifecycle !== b.lifecycle ||
      r.hand_number !== b.hand_number ||
      r.custody_id !== b.custody_id ||
      r.generation !== b.lease_generation ||
      r.evidence_id !== expected.custody_id
    )
      throw new Error('f06_original_finish_unproven');
  }
  async finish(outcome: 'accepted' | 'never_started', evidenceId: string): Promise<void> {
    if (!uuid.test(evidenceId)) throw new Error('f06_evidence_invalid');
    if (outcome === 'accepted' && this.phase !== 'attempted')
      throw new Error('f06_hand_not_attempted');
    if (outcome === 'never_started' && this.durableCustodyEvidence !== evidenceId)
      throw new Error('f06_termination_evidence_missing');
    if (!this.current()) throw new Error('f06_owner_changed');
    const b = this.binding;
    const isVerifiedAcceptedRow = (row: Record<string, unknown> | null): boolean =>
      !!row &&
      row.ok === true &&
      row.tournament_id === b.tournament_id &&
      row.generation === b.lease_generation &&
      row.custody_id === b.custody_id &&
      row.evidence_id === evidenceId &&
      row.permit_id === b.permit_id &&
      row.table_id === b.table_id &&
      row.lifecycle === b.lifecycle &&
      row.hand_number === b.hand_number &&
      row.state === outcome;
    if (outcome === 'accepted' && this.stagedAcceptedReceipt?.evidenceId === evidenceId) {
      const staged = this.stagedAcceptedReceipt.row;
      this.stagedAcceptedReceipt = null;
      if (this.current() && isVerifiedAcceptedRow(staged)) {
        return;
      }
    }
    this.stagedAcceptedReceipt = null;
    // SQL must verify the evidence row, not trust the local phase or signature.
    const result = await this.rpc('fn_f06_finish_hand', {
      p_tournament_id: b.tournament_id,
      p_lease_generation: this.writerGeneration,
      p_permit_id: b.permit_id,
      p_outcome: outcome,
      p_evidence_id: evidenceId,
    });
    if (!this.current()) throw new Error('f06_owner_changed');
    const row = result.data as Record<string, unknown> | null;
    if (result.error || !isVerifiedAcceptedRow(row))
      throw new Error('f06_finish_unproven', result.error ? { cause: result.error } : undefined);
  }
  /**
   * Called by the exact preparation's finally block after it relinquishes the
   * start boundary without attempting a controller. The irreversible local
   * fence precedes transport; only the exact durable receipt frees admission.
   */
  async cancelPreparedHand(): Promise<void> {
    if ((this.phase !== 'reserved' && !this.preparedCancellation) || !this.current())
      throw new Error('f06_prepared_cancellation_unproven');
    this.preparedCancellation = true;
    this.phase = 'terminated';
    if (this.fusedBeginPending) {
      this.fusedBeginPending = false;
      this.fusedNoDbRowCommitted = true;
      return;
    }
    const b = this.binding;
    const input = {
      p_tournament_id: b.tournament_id,
      p_lease_generation: b.lease_generation,
      p_table_id: b.table_id,
      p_lifecycle: b.lifecycle,
      p_permit_id: b.permit_id,
      p_hand_number: b.hand_number,
      p_custody_id: b.custody_id,
    };
    const valid = (data: unknown): boolean => {
      const r = data as Record<string, unknown> | null;
      return (
        !!r &&
        r.ok === true &&
        r.state === 'never_started' &&
        r.evidence_id === b.permit_id &&
        r.tournament_id === b.tournament_id &&
        r.table_id === b.table_id &&
        r.lifecycle === b.lifecycle &&
        r.hand_number === b.hand_number &&
        r.permit_id === b.permit_id &&
        r.custody_id === b.custody_id &&
        r.generation === b.lease_generation
      );
    };
    const result = await observeCurrentEngineWriter(
      'permit-finish',
      JSON.stringify({ ...b, kind: 'prepared-cancellation' }),
      () => this.rpc('fn_f06_cancel_prepared_hand', input),
      (value) => !!value.error || !valid(value.data)
    );
    if (!this.current() || result.error || !valid(result.data))
      throw new Error(
        'f06_prepared_cancellation_unknown',
        result.error ? { cause: result.error } : undefined
      );
  }
  private preparedCancellation = false;
  hasPreparedCancellation(): boolean {
    return this.preparedCancellation;
  }

  /**
   * A RETAINED PREPARED ORIGINAL IS CANCELLED, NOT FENCED (hand delay,
   * 2026-11-19). The seq-0 save of an unstarted original now runs under the
   * between-hands rest, so a pause can meet a saved hand that never started.
   * Only this object can prove the start never ran (`start` was never
   * called after attemptOriginalRetention); it gives that proof up first,
   * synchronously, so no later start can race the release, then asks SQL to
   * delete the unstarted capsule and close the permit never_started in one
   * transaction (fn_f06_cancel_retained_prepared_hand). The receipt is the
   * same one fn_f06_cancel_prepared_hand writes. A lost reply keeps the
   * intent: the same call replays with the same identity. The phase stays
   * `attempted` until the receipt is proved, so a caller that cannot finish
   * the release leaves the capsule custody exactly as it was.
   */
  async cancelRetainedPreparedHand(): Promise<void> {
    if (
      !this.current() ||
      this.phase !== 'attempted' ||
      !(this.originalRetentionAwaitingStart || this.retainedCancellation)
    )
      throw new Error('f06_retained_cancellation_unproven');
    this.retainedCancellation = true;
    this.originalRetentionAwaitingStart = false; // start() is refused from here on.
    if (this.fusedBeginPending || this.fusedNoDbRowCommitted) {
      this.fusedBeginPending = false;
      this.fusedNoDbRowCommitted = true;
      this.phase = 'terminated';
      this.preparedCancellation = true;
      return;
    }
    const b = this.binding;
    const input = {
      p_tournament_id: b.tournament_id,
      p_lease_generation: b.lease_generation,
      p_table_id: b.table_id,
      p_lifecycle: b.lifecycle,
      p_permit_id: b.permit_id,
      p_hand_number: b.hand_number,
      p_custody_id: b.custody_id,
    };
    const valid = (data: unknown): boolean => {
      const r = data as Record<string, unknown> | null;
      return (
        !!r &&
        r.ok === true &&
        r.state === 'never_started' &&
        r.evidence_id === b.permit_id &&
        r.tournament_id === b.tournament_id &&
        r.table_id === b.table_id &&
        r.lifecycle === b.lifecycle &&
        r.hand_number === b.hand_number &&
        r.permit_id === b.permit_id &&
        r.custody_id === b.custody_id &&
        r.generation === b.lease_generation
      );
    };
    const result = await observeCurrentEngineWriter(
      'permit-finish',
      JSON.stringify({ ...b, kind: 'retained-prepared-cancellation' }),
      () => this.rpc('fn_f06_cancel_retained_prepared_hand', input),
      (value) => !!value.error || !valid(value.data)
    );
    if (!this.current() || result.error || !valid(result.data))
      throw new Error(
        'f06_retained_cancellation_unknown',
        result.error ? { cause: result.error } : undefined
      );
    this.phase = 'terminated';
    this.preparedCancellation = true;
  }
  private retainedCancellation = false;
  /** A retained prepared original whose release was asked for; never starts. */
  hasRetainedCancellation(): boolean {
    return this.retainedCancellation;
  }

  assertPreparedStartAllowed(): void {
    if (this.phase !== 'reserved' || !this.current() || !this.startAllowed())
      throw new Error('f06_start_unproven');
  }

  /** A retention request may commit even when its answer is lost. */
  attemptOriginalRetention(): void {
    this.assertPreparedStartAllowed();
    this.phase = 'attempted';
    this.originalRetentionAwaitingStart = true;
  }

  /** Must wrap the final synchronous persistence/start block, with no await. */
  start(actuate: () => void): void {
    if (
      (this.phase !== 'reserved' &&
        !(this.phase === 'attempted' && this.originalRetentionAwaitingStart)) ||
      !this.current() ||
      !this.startAllowed()
    )
      throw new Error('f06_start_unproven');
    this.originalRetentionAwaitingStart = false;
    this.phase = 'attempted'; // A partial throw never becomes never_started.
    actuate();
  }
  async terminateUnstarted(
    stop: () => Promise<void>,
    released: () => boolean,
    proof: {
      evidence_id: string;
      process_boot_id: string;
      engine_generation: string;
      key_id: string;
      key: Uint8Array;
    }
  ): Promise<Readonly<F06TerminationReceipt>> {
    if (this.receipt) return this.receipt;
    if (this.phase === 'attempted') throw new Error('f06_hand_may_have_started');
    for (const value of [
      proof.evidence_id,
      proof.process_boot_id,
      proof.engine_generation,
      proof.key_id,
    ])
      if (!uuid.test(value)) throw new Error('f06_termination_identity_invalid');
    if (proof.key.byteLength < 32) throw new Error('f06_termination_key_invalid');
    // Invalidates start synchronously before stop joins any pending work.
    this.phase = 'terminated';
    await stop();
    if (!released() || !this.current()) throw new Error('f06_termination_unproven');
    const body = {
      ...this.binding,
      schema_version: 1 as const,
      evidence_id: proof.evidence_id,
      process_boot_id: proof.process_boot_id,
      engine_generation: proof.engine_generation,
      key_id: proof.key_id,
      outcome: 'never_started' as const,
    };
    this.receipt = Object.freeze({
      ...body,
      signature: createHmac('sha256', proof.key).update(payload(body)).digest('hex'),
    });
    return this.receipt;
  }
}
export function verifyF06TerminationReceipt(
  receipt: F06TerminationReceipt,
  key: Uint8Array
): boolean {
  try {
    identity(receipt);
    if (
      receipt.schema_version !== 1 ||
      receipt.outcome !== 'never_started' ||
      !/^[a-f0-9]{64}$/.test(receipt.signature)
    )
      return false;
    for (const v of [
      receipt.evidence_id,
      receipt.process_boot_id,
      receipt.engine_generation,
      receipt.key_id,
    ])
      if (!uuid.test(v)) return false;
    const expected = createHmac('sha256', key).update(payload(receipt)).digest();
    return timingSafeEqual(expected, Buffer.from(receipt.signature, 'hex'));
  } catch {
    return false;
  }
}
