/**
 * A READ THAT NEVER HAPPENED IS NOT A BALANCE OF ZERO.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The 2026-08-25 audit established this rule and fixed ONE call site (the
 * tournament sign-up gate), but left `WalletService.getPlayerBalance` in
 * place - a helper whose entire body was `return r.balance ?? 0`. Five more
 * sites kept the defect, and it got worse on 2026-08-27 when
 * `readPlayerBalance` stopped falling back to the retired wallet pool: an
 * unreachable RPC used to answer with a stale number and now honestly
 * answers null, so the `?? 0` fires far more often.
 *
 * What a false zero actually did:
 *   useGlobalBalanceSync  wrote it into useUserStore.totalChips, the GLOBAL
 *                         figure the whole app renders - one refused read
 *                         blanked a funded player everywhere at once
 *   ChipTransferModal     senderBalance gates the send, so it BLOCKED AN
 *                         AGENT FROM SENDING CHIPS THEY ACTUALLY HELD
 *   TablePage x3          buy-in sheet, add-on affordability, balance resync
 *
 * These are source pins rather than render tests on purpose: the property is
 * "no call site collapses unknown into a number", which is a statement about
 * every site at once, and a render test would only ever cover the one screen
 * somebody remembered to write.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useGlobalBalanceSync } from '../../src/core/useGlobalBalanceSync';
import { WalletService } from '../../src/services/WalletService';
import { useUserStore } from '../../src/stores/useUserStore';
import { useWalletStore } from '../../src/stores/useWalletStore';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
/** Strip comments so the prose ABOUT the old bug cannot satisfy a pin. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the collapsing balance helper is gone', () => {
  it('WalletService no longer exposes getPlayerBalance', () => {
    const wallet = code(read('src/services/WalletService.ts'));
    expect(wallet).not.toMatch(/async getPlayerBalance\(/);
  });

  it('readPlayerBalance still exists and can still answer "unknown"', () => {
    // The replacement has to be able to express the thing the helper could not.
    const wallet = code(read('src/services/WalletService.ts'));
    expect(wallet).toMatch(/async readPlayerBalance\(/);
    expect(wallet).toMatch(/return \{ balance: null, source: 'failed' \}/);
  });

  it('no source file calls the deleted helper', () => {
    for (const f of [
      'src/core/useGlobalBalanceSync.ts',
      'src/components/agent/ChipTransferModal.tsx',
      'src/pages/TablePage.tsx',
      'src/components/tournament/signUpDialog.tsx',
    ]) {
      expect(code(read(f)), `${f} still calls getPlayerBalance`).not.toMatch(/getPlayerBalance\(/);
    }
  });
});

describe('the five recovered call sites guard on null', () => {
  /* THE REAL HOOK RUNS (2026-12-24): the search this replaces passed as long as
     the null check was somewhere near the write. */
  describe('the global chip figure', () => {
    beforeEach(() => {
      useUserStore.setState({ user: { id: 'user-1' } as never, totalChips: 750 });
      vi.spyOn(useWalletStore.getState(), 'loadBalances').mockResolvedValue(undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    const shownAfter = async (balance: number | null) => {
      const read = vi
        .spyOn(WalletService, 'readPlayerBalance')
        .mockResolvedValue({ balance, source: balance === null ? 'failed' : 'rpc' });
      const hook = renderHook(() => useGlobalBalanceSync());
      await waitFor(() => expect(read).toHaveBeenCalledWith('user-1'));
      await new Promise((done) => setTimeout(done, 20));
      hook.unmount();
      return useUserStore.getState().totalChips;
    };

    it('is left alone by a refused read', async () => {
      expect(await shownAfter(null)).toBe(750);
    });

    it('takes a real answer, zero included', async () => {
      expect(await shownAfter(320)).toBe(320);
      expect(await shownAfter(0)).toBe(0);
    });
  });

  /**
   * MOVED, NOT DROPPED (phase 3 of 7, 2026-08-31).
   *
   * This pin used to require ChipTransferModal to call
   * WalletService.readPlayerBalance and null-guard the result. The modal no
   * longer calls it, because reading the GLOBAL player wallet was itself the
   * larger bug: that is not the account either of its sends debits. It now
   * reads the club treasury for a bank role (through fn_club_money_panel, the
   * role-checked read, since the 2026-10-09 launch audit) and
   * agents.agent_wallet_balance for an agent, which is the account that
   * actually moves.
   *
   * The RULE this pin exists for is unchanged and still enforced here: an
   * unreadable balance must stay UNKNOWN and must never harden into a zero
   * that refuses a send the server would have allowed. The mechanism is now a
   * `number | null` that only the error-free branch writes, and a guard that
   * refuses only on a number it actually has.
   */
  it('an agent is never told they have nothing to send', () => {
    const src = code(read('src/components/agent/ChipTransferModal.tsx'));
    // Unknown is representable, and is where it starts.
    expect(src).toMatch(/useState<number \| null>\(null\)/);
    // Only a read that did NOT error may write a number. The treasury comes
    // from the authorized money panel and an absent figure stays unknown.
    expect(src).toMatch(/authorized === true/);
    expect(src).toMatch(/setSenderBalance\(Number\.isFinite\(treasury\) \? treasury : null\)/);
    expect(src).not.toMatch(/select\('chip_treasury'\)/);
    expect(src).toMatch(/if \(!floatErr\) setSenderBalance\(/);
    // And the send guard refuses only on a number it has.
    expect(src).toMatch(/senderBalance !== null && transferAmount > senderBalance/);
    // The global wallet is not consulted for a club-scoped send any more.
    expect(src).not.toMatch(/readPlayerBalance\(/);
  });

  it('the table balance is not zeroed by a failed buy-in or resync read', () => {
    const src = code(read('src/pages/TablePage.tsx'));
    // Both the buy-in read and the realtime resync guard before setting.
    const guarded = src.match(
      /if \(rb\.balance !== null\) setBalanceIfCurrent\(\w+, rb\.balance\)/g
    );
    expect(guarded, 'expected both TablePage balance writes to be null-guarded').toHaveLength(2);
    expect(src).not.toMatch(/\.then\(setBalanceIfCurrent\)/);
  });
});
