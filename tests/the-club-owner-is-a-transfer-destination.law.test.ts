/**
 * LAW - THE CLUB OWNER IS A TRANSFER DESTINATION (Dan, 2026-12-31)
 *
 * "WHEN YOU ARE IN PLAYER MANAGEMENT UNDER 'TRANSFER TO ANOTHER AGENT' MY
 * ACCOUNT 'KINGFISH' IS NOT LISTED AS AN OPTION. I NEED TO SOMETIMES BE ABLE TO
 * TRANSFER A PLAYER OR AGENT TO MY ACCOUNT, AND CURRENTLY I CAN NOT DO THIS."
 *
 * One role list caused it: fn_preview_club_assignment accepted only the three
 * agent tiers as a destination, and both assignment controls offered only what
 * it accepts. Migration 20261231235632 accepts the owner on the club membership
 * (150 of 167 owners hold no agents row) and makes an agent moved to the owner
 * a top-level agent. This keeps the newest definition of each function, and
 * both controls, on that side, whoever writes them next. Behaviour was proved
 * on PostgreSQL against the production bodies (changelog of the same date).
 *
 * Registry: docs/laws.d/the-club-owner-is-a-transfer-destination.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const newest = (name: string): string => {
  const head = new RegExp(
    `create\\s+or\\s+replace\\s+function\\s+${name.replace('.', '\\.')}\\s*\\(`,
    'i'
  );
  const text = migrationText(
    migrationNames()
      .filter((file) => head.test(migrationText(file)))
      .at(-1)!
  );
  const from = text.slice(text.search(head));
  const quote = /\bas\s+(\$\w*\$)/i.exec(from)!;
  const start = quote.index + quote[0].length;
  return from.slice(start, from.indexOf(quote[1], start)).replace(/\s+/g, ' ');
};
const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('the club owner is a transfer destination', () => {
  it('reviews a move to the owner on the membership, with no agents row required', () => {
    const body = newest('public.fn_preview_club_assignment');
    const destination = body.slice(
      body.indexOf('INTO destination'),
      body.indexOf("IF destination IS NULL THEN RAISE EXCEPTION 'agent_not_active_in_club'")
    );
    expect(destination).toContain('LEFT JOIN public.agents a ON');
    expect(destination).toContain(
      "AND (m.role='owner' OR (a.status='active' AND m.role IN ('super_agent','agent','sub_agent')))"
    );
    expect(destination).toContain('public.fn_cashier_member_is_active(m.club_id,m.user_id)');
  });

  it('applies a move to the owner with no agents row, and leaves a moved agent top-level', () => {
    const body = newest('smarter_private.apply_club_assignment');
    const owner = body.slice(
      body.indexOf('SELECT true INTO v_owner'),
      body.indexOf('IF p_agent_user_id=ANY(v_ids)')
    );
    expect(owner).toContain("AND m.role='owner'");
    expect(owner).toContain('public.fn_cashier_member_is_active(m.club_id,m.user_id)');
    // Never the owner's own agents row as the parent: its wallet rate would cap
    // the moved agent (fn_guard_agent_agreement).
    expect(owner).toContain(
      "IF COALESCE(v_owner,false) THEN v_parent:=NULL; v_rank:=public.fn_club_role_rank('owner');"
    );
    // Every other destination still needs its active agents row.
    expect(owner).toContain("a.status='active'");
    expect(owner).toContain("IF v_parent IS NULL THEN RAISE EXCEPTION 'agent_not_active_in_club'");
    expect(body).toContain('UPDATE public.agents SET parent_agent_id=v_parent');
  });

  it('offers the owner on the Player Record and in Assign And Transfer', () => {
    const record = source('src/components/club/MemberAssignAgent.tsx');
    expect(record).toContain(".eq('role', OWNER_ROLE)");
    expect(record).toMatch(/role === OWNER_ROLE\s*\?\s*ownerIds\.has\(id\)/);
    const panel = source('src/components/agent/AgentAssignmentPanel.tsx');
    expect(panel).toMatch(
      /const destinations = agents\.filter\(\(m\) => m\.role === 'owner' \|\| AGENT_ROLES\.includes\(m\.role\)\)/
    );
    expect(panel).toMatch(/\{destinations\s*\.filter\(/);
  });
});
