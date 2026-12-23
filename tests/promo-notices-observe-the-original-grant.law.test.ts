import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const sql = read(
  'supabase/migrations/20261116163759_promo_grant_notices_progress_pushes_and_digest_share_origina.sql'
);
describe('promo notices observe original financial authority', () => {
  it('observes accepted source fees without settling or acquiring member/grant locks', () => {
    const observer = sql
      .split('CREATE FUNCTION public.fn_ca_promo_fee_notice()')[1]
      .split('END $$;')[0];
    expect(observer).toContain('fn_ca_promo_play_through_state(NEW.club_id,NEW.player_id)');
    expect(observer).not.toMatch(
      /PERFORM\s+public\.fn_ca_promo_play_through_settle|FOR\s+(?:NO KEY\s+)?UPDATE|pg_advisory|UPDATE\s+public\./
    );
    expect(sql).toMatch(
      /ca_promo_fee_notice AFTER INSERT ON public\.rake_attributions\s+DEFERRABLE INITIALLY DEFERRED/
    );
    expect(sql).toMatch(
      /ca_promo_entry_notice AFTER INSERT ON public\.accounting_tournament_fee_sources\s+DEFERRABLE INITIALLY DEFERRED/
    );
    expect(sql).toMatch(
      /ca_promo_paid_entry_notice AFTER INSERT ON public\.ca_promo_event_fee_consumption_receipts\s+DEFERRABLE INITIALLY DEFERRED/
    );
  });
  it('never waits on optional progress ordering or skips received and completed receipts', () => {
    const emitter = sql
      .split('CREATE FUNCTION public.fn_ca_promo_emit_notice(')[1]
      .split('END $$;')[0];
    expect(emitter).toContain(
      "pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'"
    );
    expect(emitter).not.toMatch(/\bpg_advisory_xact_lock\(/);
    expect(emitter.split(' ELSE')[0]).not.toContain('pg_try_advisory');
    expect(sql).not.toContain('pg_sleep');
  });
  it('only announces earned completion after the original final met closure', () => {
    expect(sql).toContain("NEW.close_reason='met'");
    expect(sql).toContain("'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target");
    expect(sql).toContain('PRIMARY KEY(grant_id,milestone)');
    expect(sql).toContain('promo_notice_milestone_is_immutable');
    expect(sql).toContain("milestone='near'");
    expect(sql).toContain("NEW.close_reason='override'");
    expect(sql).toContain("'manual_release',OLD.remaining,0,NEW.fee_target");
  });
  it('announces the exact earned W transition separately from principal and support overrides', () => {
    const callback = sql
      .split('CREATE FUNCTION public.fn_ca_promo_notice_profit_unlocked(')[1]
      .split('END $$;')[0];
    expect(callback).toContain('actual_at IS DISTINCT FROM p_unlocked_at');
    expect(callback).toContain('public.ca_promo_profit_gates');
    expect(callback).toContain('public.ca_promo_profit_custody');
    expect(callback).toContain("VALUES(g.id,'profit_unlocked',n,0,target,target)");
    expect(callback).toContain('target:=g.amount*2');
    expect(callback).not.toMatch(
      /UPDATE\s+public\.|FOR\s+UPDATE|fn_ca_promo_play_through_settle|pg_advisory/
    );
    expect(sql).not.toMatch(/CREATE TRIGGER.*ON public\.ca_promo_profit_gates/);
    expect(sql).toContain('Original Promo Principal Halfway');
    expect(sql).toContain('original_support_override_required');
    expect(sql).toContain("VALUES(g.id,'support_override',n,0,0,g.fee_target)");
    expect(sql).toContain('fn_ca_promo_notice_support_override(NEW.id)');
  });
  it('shows review holds separately and uses the existing authorized override', () => {
    expect(read('src/components/wallet/PromoPlayThroughProgress.tsx')).toContain(
      'Held For Source Review'
    );
    expect(read('src/services/PromoPlayThroughService.ts')).toContain(
      "rpc('fn_ca_promo_play_through_override'"
    );
    expect(read('src/pages/MemberManagementPage.tsx')).toContain(
      "['owner', 'co_owner', 'admin'].includes(myRole)"
    );
  });
  it('puts the same promo terms into the actual pre-play agreement and legal page', () => {
    expect(read('src/components/legal/TOSAcceptanceModal.tsx')).toContain(
      '<p>{PROMO_PLAY_THROUGH_TERMS}</p>'
    );
    expect(read('src/pages/legal/TermsOfServicePage.tsx')).toContain(
      '<p>{PROMO_PLAY_THROUGH_TERMS}</p>'
    );
  });
  it('runs native source/bridge proof and formats original funders in the real daily consumer', () => {
    expect(read('.github/workflows/promo-play-through.yml')).toContain(
      'python3 scripts/ci/test-promo-notices.py'
    );
    expect(read('.github/scripts/estate-digest.mjs')).toContain(
      "sb('/rest/v1/rpc/fn_ca_promo_daily_digest'"
    );
    expect(sql).toContain('ca_promo_integrity_source_grants');
    expect(sql).not.toContain('CREATE FUNCTION public.fn_ca_promo_custody_reconcile_rows');
    expect(sql).toContain(
      'FROM public.ca_promo_play_through_grants g LEFT JOIN public.ca_promo_principal_custody c'
    );
    expect(sql).toContain(
      'GROUP BY g.id HAVING g.closed_at IS NULL OR COALESCE(sum(c.amount),0)<>0'
    );
    expect(sql).toContain(
      'ca_promo_integrity_release_notice AFTER INSERT ON public.ca_promo_integrity_releases'
    );
    expect(read('src/stores/useHeaderDataStore.ts')).toContain(
      "masterBus.emit('NOTIFICATION_RECEIVED', { notification: row })"
    );
    expect(read('src/App.tsx')).toContain('<HeaderAppearanceSync');
    expect(read('src/services/PromoIntegrityService.ts')).toContain(
      "rpc('fn_ca_promo_integrity_release'"
    );
    expect(read('src/components/club/MemberIntegrityReview.tsx')).toContain('item.can_release');
  });
  it('says every current notice in plain words without contract terms', () => {
    // Owner request, December 22, 2026: players found the promo wording confusing.
    const plain = read(
      'supabase/migrations/20261222192437_promo_notices_say_it_in_plain_words.sql'
    );
    expect(plain).toContain("'You Got '");
    expect(plain).toContain("' In Fees To Cash Out Your Winnings, '");
    expect(plain).toContain("' To Cash Out The Chips.'");
    expect(plain).toContain("title:='Your Free Chips Are Unlocked'");
    expect(plain).toContain("'Your Promo Winnings Are Unlocked'");
    const statements = plain.replace(/^\s*--.*$/gm, '');
    expect(statements).not.toMatch(
      /Promo Principal|Qualifying Fees|Original Grant|Play-Through Fees/
    );
  });
  it('says the refund, chip review and support notices in plain words too', () => {
    const plain = read(
      'supabase/migrations/20261222235704_promo_refund_and_support_notices_say_it_in_plain_words.sql'
    );
    expect(plain).toContain('You Still Need To Pay The Same Fees To Cash Them Out.');
    expect(plain).toContain("'Your Chip Review Is Finished'");
    expect(plain).toContain("'Support Updated Your Promo Chips'");
    const statements = plain.replace(/^\s*--.*$/gm, '');
    expect(statements).not.toMatch(
      /Play[- ]Through|Promo Grant|Sponsor|Source Review|Restrictions/
    );
  });
});
