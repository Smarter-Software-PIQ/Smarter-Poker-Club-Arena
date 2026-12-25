/**
 * Every offer the Promotions page counts is one the server counts and the owner
 * sees by name. Until 2026-12-25 the page sent 'micro_task' and the server's
 * list did not hold it, so every press on a Micro Task was dropped in silence.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const counted = () => {
  const bodies = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f >= '20261222012853')
    .sort()
    .flatMap(
      (f) =>
        readFileSync(DIR + f, 'utf8').match(
          /FUNCTION public\.fn_club_promo_offer_tap\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;/g
        ) ?? []
    );
  const list = /p_offer NOT IN \(([^)]*)\)/.exec(bodies.at(-1)!)![1];
  return [...list.matchAll(/'(\w+)'/g)].map((m) => m[1]);
};

it('counts every offer the page sends', () => {
  const page = readFileSync('src/components/lobby/ClubPromotions.tsx', 'utf8');
  const sent = [...page.matchAll(/(?:recordOfferTap\(clubId, |go\()'(\w+)'/g)].map((m) => m[1]);
  expect(sent).toContain('micro_task');
  expect(sent.length).toBeGreaterThan(12);
  for (const offer of sent) expect(counted(), offer).toContain(offer);
});

it('names each counted offer to the owner', () => {
  const controls = readFileSync('src/components/lobby/ReferralOwnerControls.tsx', 'utf8');
  const names = /OFFER_NAMES[^{]*\{([\s\S]*?)\n\};/.exec(controls)![1];
  for (const offer of counted()) expect(names, offer).toMatch(new RegExp(`\\b${offer}:`));
});
