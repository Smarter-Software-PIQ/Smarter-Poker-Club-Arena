import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Owner, 2026-12-31: "THE RED NOTIFICATION DOESN'T GO AWAY WHEN ITS READ OR
// MARKED AS PAID" and "THAT COMES FROM THE ACCOUNT WHO ISSUES IT ONLY".
const dir = resolve(process.cwd(), 'supabase/migrations');
const files = readdirSync(dir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

/** The newest migration that defines a function, and the body it gives it. */
function newestBody(name: string): string {
  const head = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\s*\\(`, 'i');
  for (const file of [...files].reverse()) {
    const sql = readFileSync(resolve(dir, file), 'utf8');
    const at = sql.search(head);
    if (at === -1) continue;
    const rest = sql.slice(at);
    const tag = rest.match(/AS\s+(\$[a-z_]*\$)/i)?.[1];
    if (!tag) throw new Error(`${file}: no body for ${name}`);
    const from = rest.indexOf(tag) + tag.length;
    return rest.slice(from, rest.indexOf(tag, from));
  }
  throw new Error(`${name} is not defined in any migration`);
}

describe('an invoice badge counts only open balances', () => {
  for (const name of [
    'fn_messenger_private_invoice_attention',
    'fn_messenger_private_invoice_attention_ids',
  ]) {
    it(`${name} asks for a balance, not only a status`, () => {
      const body = newestBody(name);
      expect(body).toContain("i.invoice_type IS DISTINCT FROM 'union_weekly_credit_note'");
      expect(body).toContain('public.fn_union_invoice_outstanding(i.id) > 0');
      expect(body).toMatch(
        /ci\.status IN \('pending', 'partial', 'overdue'\) AND ci\.amount_remaining > 0/
      );
    });
  }

  it('the billed agent is refused before anything is written', () => {
    const body = newestBody('fn_process_credit_invoice_payment');
    const refusal = body.indexOf("'only_the_issuer_marks_paid'");
    expect(refusal).toBeGreaterThan(-1);
    expect(body).toMatch(
      /IF p_method='wallet' OR \(actor IS NOT NULL AND actor=agent\.user_id\) THEN/
    );
    expect(refusal).toBeLessThan(body.search(/INSERT INTO|UPDATE public\./i));
  });

  it('the agent portal offers the billed agent no payment control', () => {
    const panel = readFileSync(
      resolve(process.cwd(), 'src/components/agent/AgentInvoicesPanel.tsx'),
      'utf8'
    );
    expect(panel).not.toMatch(/processPayment|Pay Now/);
    // The browser code behind Pay Now is gone too, so nothing can bring it back quietly.
    const service = readFileSync(resolve(process.cwd(), 'src/services/CreditService.ts'), 'utf8');
    expect(service).not.toMatch(/processPayment|fn_process_credit_invoice_payment/);
  });
});
