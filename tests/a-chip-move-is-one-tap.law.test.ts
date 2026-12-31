import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * LAW: A CHIP MOVE IS ONE TAP, AND IT FOLLOWS THE CHIPS (Dan, 2026-12-31).
 *
 * "TRANSACTIONS SHOULD BE INSTANT AND NOT HAVE ALL THE EXTRA STEPS, OR RELEASE
 * BUTTONS! THEY NEED TO AUTO SEND, AUTO TAKE BACK NO EXTRA STEPS OR BULLSHIT"
 *
 * How each piece broke, so the shape is recognised when it comes back:
 *  - The claim forms set their wallet to Player Wallet on open and never read
 *    the member's balances. Harmless while a claim on an empty wallet was
 *    simply disabled; on 2026-12-11 owner claims learned to WAIT for future
 *    chips, and the same default could then open a live claim on the wrong
 *    wallet (2,500 queued on an empty wallet, 2026-12-31).
 *  - Each incident was answered with one more step: a confirmation before
 *    queueing (2026-12-12, after 140.69 of stacked claims drained a player), a
 *    refusal while a claim was open, a release button to get past the
 *    refusal. Every step was correct alone; together one undo took three
 *    tries.
 *  - A form reopened on the same member decided from the previous opening's
 *    balances, because the read was keyed without the opening.
 *
 * The cure is not another step. The wallet comes from balances read for this
 * opening; one tap takes what is there; nothing is left to collect later
 * unless the owner ticked it; the viewer's own earlier claim is replaced.
 * CLAUDE.md 10.91.
 */
const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(path);
  }
  return out;
}
const SRC = sources(join(ROOT, 'src')).map((path) => ({
  path: relative(ROOT, path),
  text: readFileSync(path, 'utf8'),
}));

/** The second-step labels and the "do this first" sentences that were removed. */
const RETIRED_STEPS = [
  'Yes, Claim And Queue Remainder',
  'Yes, Claim It',
  'Yes, Send It',
  'Yes, Pull And Queue',
  'Release It Below',
  'Release It In Club Cashier',
  'Release It In Union Wallet',
  'ownerClaimOpenWalletMessage',
  'claimNeedsConfirm',
  'confirmingQueuedClaim',
  'confirmingQueuedPull',
  // The classic cashier's dialogs in front of a large send and a large cash-out.
  'Protected Transfer',
  'Confirm Secure Cashout',
  'Escrow Verification',
];

/** Every form that can ask the server for an owner claim. */
const OWNER_CLAIM_FORMS = [
  'src/pages/CashierTradePage.tsx',
  'src/components/wallet/WalletCashierModal.tsx',
  'src/components/union/UnionWalletModal.tsx',
];

describe('LAW: a chip move is one tap, and it follows the chips', () => {
  it('no retired second step or "release it first" sentence is in the client', () => {
    const found = SRC.flatMap(({ path, text }) =>
      RETIRED_STEPS.filter((step) => text.includes(step)).map((step) => `${path}: ${step}`)
    );
    expect(found).toEqual([]);
  });

  it('only the known forms ask for an owner claim, so a new one cannot skip the rule unseen', () => {
    const callers = SRC.filter(
      ({ path, text }) =>
        /rpc\(\s*['"]fn_owner_wallet_claim_back['"]/.test(text) ||
        (path !== 'src/services/ownerWalletClaim.ts' &&
          path !== 'src/services/CashierWalletRecovery.ts' &&
          /managementClaimAction|memberClaimRpc\(/.test(text) &&
          /supabase\s*\.rpc\(/.test(text))
    )
      .map(({ path }) => path)
      .sort();
    expect(callers).toEqual([...OWNER_CLAIM_FORMS].sort());
  });

  it.each(OWNER_CLAIM_FORMS)(
    '%s plans the claim from balances and opens on the funded wallet',
    (path) => {
      const text = read(path);
      expect(text).toMatch(/planInstantClaim\(/);
      expect(text).toMatch(/preferredClaimSource\(/);
    }
  );

  it.each(OWNER_CLAIM_FORMS)('%s waits for chips only on the owner’s own tick', (path) => {
    const text = read(path);
    // The plan is told to wait by a named piece of state, never a literal true.
    expect(text).toMatch(/waitForChips:\s*[A-Za-z_!(]/);
    expect(text).not.toMatch(/waitForChips:\s*true\b/);
    expect(text).toContain('Also Take The Rest When Chips Return');
  });

  it.each(OWNER_CLAIM_FORMS)(
    '%s replaces the viewer’s own earlier claim and releases an unasked remainder',
    (path) => {
      const text = read(path);
      expect(text).toContain('existing_actor_is_caller');
      expect((text.match(/'fn_cancel_owner_wallet_claim'/g) ?? []).length).toBeGreaterThanOrEqual(
        2
      );
      // A claim sent in the maintenance break still collects after it.
      expect(text).toContain("pending_reason !== 'platform_frozen'");
    }
  );

  it.each(OWNER_CLAIM_FORMS)('%s reads balances for each opening, never a previous one', (path) => {
    expect(read(path)).toMatch(/claimOpening|pullOpening/);
  });

  it('the plan itself can never wait unasked, cross into promo, or read an unread wallet as chips', () => {
    const service = read('src/services/ownerWalletClaim.ts');
    expect(service).toContain('const waits = input.waitForChips ? rest : 0;');
    expect(service).toContain(
      "export const CHIP_CLAIM_SOURCES = ['player_wallet', 'agent_wallet'] as const;"
    );
    expect(service).toMatch(/heldChips\(input\.balances, wallet\) \?\? 0/);
  });

  it('the rule is written where the next agent reads it', () => {
    expect(read('CLAUDE.md')).toContain(
      '## 10.91 A CHIP MOVE IS ONE TAP, AND IT FOLLOWS THE CHIPS (Dan, 2026-12-31, BINDING)'
    );
  });
});
