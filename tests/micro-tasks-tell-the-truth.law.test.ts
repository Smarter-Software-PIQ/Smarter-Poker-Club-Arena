/**
 * Dan, 2026-12-24, on the list of made-up Micro Task facts: "FULLY BUILD, FIX
 * AND ENHANCE ALL OF THESE". Each pin is something the page showed players that
 * nobody had said: stars hashed from the offer id ("5.0 (11)" with no rating in
 * the database), "5 Min" for a first DoorDash delivery, a partner's "typical"
 * credit time, picture files that do not exist, "Unlimited Daily Earnings", and
 * a paid message waiting on two tables that never broadcast.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  listMicroTasks,
  microTaskShownTime,
  microTaskSuccessLine,
  microTaskTimeLine,
  normalizeEarnOffer,
  readEarnFeedBundle,
} from '../src/lib/earnDiamondsFeed';

const feed = readFileSync('src/lib/earnDiamondsFeed.ts', 'utf8');
const menu = readFileSync('src/components/lobby/MicroTasksMenu.tsx', 'utf8');
const card = readFileSync('src/components/lobby/MicroTaskCard.tsx', 'utf8');
const css = readFileSync('src/components/lobby/ClubPromotions.css', 'utf8');

const offer = (more: Record<string, unknown> = {}) =>
  normalizeEarnOffer({ id: 'p:1', provider: 'p', title: 'Task', payoutDiamonds: 10, ...more })!;

describe('LAW: Micro Tasks tell the truth', () => {
  it('has no rating, time or success rate until somebody supplies one', () => {
    expect(offer()).toMatchObject({
      rating: null,
      ratingCount: 0,
      estimatedMinutes: null,
      conversion: null,
    });
    // A rating the server cannot tie to a player is not a rating.
    expect(offer({ rating: 5, ratingCount: 11 })).toMatchObject({ rating: null, ratingCount: 0 });
  });

  it('never shows a partner time as if it were measured, and never invents a missing time', () => {
    const partner = offer({
      estimatedMinutes: 12,
      timeSource: 'partner',
      timeLabel: 'Partner: 12 Min',
    });
    expect(microTaskShownTime(partner)).toBe('Partner: 12 Min');
    expect(microTaskTimeLine(partner)).toContain('Partner: 12 Min');
    expect(microTaskShownTime(partner)).not.toBe('12 Min');

    const measured = offer({
      estimatedMinutes: 12,
      timeSource: 'measured',
      timeLabel: '12 Min',
    });
    expect(microTaskShownTime(measured)).toBe('12 Min');
    expect(microTaskShownTime(measured)).not.toMatch(/Partner/i);

    const unknown = offer({ estimatedMinutes: 12, timeSource: 'unknown', timeLabel: '' });
    expect(unknown.estimatedMinutes).toBeNull();
    expect(microTaskShownTime(unknown)).toBe('');
    expect(microTaskTimeLine(unknown)).toBe(unknown.categoryLabel);

    const missing = offer();
    expect(missing.estimatedMinutes).toBeNull();
    expect(microTaskShownTime(missing)).toBe('');
    expect(feed).not.toMatch(/FALLBACK_MINUTES|estimatedMinutes:\s*\d+/);
    expect(card).toContain('microTaskTimeLine(offer)');
    expect(card).toContain('microTaskSuccessLine(offer)');
  });

  it('shows a success label only when the server sent one, never from payout', () => {
    expect(microTaskSuccessLine(offer({ payoutDiamonds: 9000 }))).toBe('');
    expect(
      microTaskSuccessLine(
        offer({
          payoutDiamonds: 9000,
          successRate: 0.42,
          successSource: 'measured',
          successLabel: 'Measured: 42%',
        })
      )
    ).toBe('Measured: 42%');
    expect(feed).not.toMatch(/successLabel:\s*[`'"].*%/);
    expect(card).not.toMatch(/payoutDiamonds[\s\S]{0,80}success/i);
  });

  it('keeps Highest Pay on advertised payoutDiamonds', () => {
    const { offers } = readEarnFeedBundle({
      offers: [
        {
          id: 'p:low',
          provider: 'p',
          title: 'Low Pay High Score',
          payoutDiamonds: 20,
          valueScore: 100,
          effort: 'easy',
        },
        {
          id: 'p:high',
          provider: 'p',
          title: 'High Pay Low Score',
          payoutDiamonds: 500,
          valueScore: 1,
          effort: 'easy',
        },
      ],
    });
    expect(listMicroTasks(offers, { key: 'top' }).tasks.map((row) => row.id)).toEqual([
      'p:high',
      'p:low',
    ]);
    expect(feed).toContain('b.payoutDiamonds - a.payoutDiamonds');
    expect(menu).toContain('b.payoutDiamonds - a.payoutDiamonds');
  });

  it('never fills a count or a clock to look busy', () => {
    for (const source of [card, menu]) {
      expect(source).not.toMatch(/Math\.max\(\s*\d+,\s*[^)]*ratingCount/);
      expect(source).not.toMatch(/Math\.max\(1, Math\.round\([^)]*estimatedMinutes/);
      expect(source).not.toMatch(/rating:\s*\d/);
    }
    expect(feed).not.toMatch(/FALLBACK_MINUTES|LIKELIHOOD_BASELINE|TYPICAL_CREDIT_MINUTES:/);
  });

  it('names no picture file, and a picture that fails shows the club art', () => {
    expect(feed).not.toMatch(/['"`/][\w-]+\.(webp|png|jpg)['"`]/);
    // One component draws a task's picture, on the card and in the open task (2026-12-25).
    const images = card.match(/<img\b[\s\S]*?\/>/g) ?? [];
    expect(images).toHaveLength(2);
    // The app's own picture gives way to ours, and ours to the club art.
    expect(images[0]).toContain('onError={() => setLost(app)}');
    expect(images[1]).toContain('onError={showFallbackArt}');
    expect(menu).not.toContain('<img');
    expect(menu).toContain('<TaskPicture');
  });

  it('promises only what the payer does', () => {
    expect(menu).not.toMatch(/Unlimited|Guarantee:/);
    expect(menu.replace(/\s+/g, ' ')).toContain(
      'When The Partner Reports It, You Get Half The Listed Diamonds, Up To 500 A Day.'
    );
    expect(menu).toContain("modal.offer.category === 'surveys' &&");
  });

  it('reads a payment instead of waiting to hear it', () => {
    expect(menu).not.toContain('postgres_changes');
    expect(menu).toContain('setInterval(');
  });

  it('wears no yellow', () => {
    expect(css).not.toMatch(/#(?:f59e0b|fbbf24|fde68a|fcd34d|ffd700)|rgba\(245, ?158, ?11/i);
  });

  it('lists only what the screened feed returned, with no client registry or keyword filter', () => {
    expect(feed).not.toMatch(/rejectionRegistry|listing-decisions|185385|Earn Haus|Fun Surveys/);
    expect(feed).not.toMatch(/gift.?card|purchase funnel|keyword/i);
    expect(menu).not.toMatch(/rejectionRegistry|listing-decisions|185385/);
    const dropped = [
      {
        id: 'offerwallgg:185385',
        provider: 'offerwallgg',
        title: 'eBay $500 Gift Card',
        category: 'games',
        payoutDiamonds: 5000,
      },
      {
        id: 'admantum:19670839',
        provider: 'admantum',
        title: 'Fun Surveys',
        category: 'surveys',
        payoutDiamonds: 90,
      },
      {
        id: 'offerwallgg:1783',
        provider: 'offerwallgg',
        title: 'Earn Haus',
        category: 'surveys',
        payoutDiamonds: 120,
      },
    ];
    // A title that merely mentions coins or an optional purchase is not a client-side reject.
    expect(
      offer({
        title: 'Collect Coins And Optional Boosts',
        description: 'Optional purchases speed play. Every milestone has a free path.',
      }).title
    ).toBe('Collect Coins And Optional Boosts');
    for (const row of dropped) {
      expect(normalizeEarnOffer(row)?.id).toBe(row.id);
    }
  });

  it('sends the first-party device id on every start and launch, and never ignores a fraud block', () => {
    expect(feed).toContain("MICRO_TASK_DEVICE_STORAGE_KEY = 'sp-mt-device'");
    expect(feed).toContain("'X-Sp-Device'");
    expect(feed).toContain("'X-Sp-Webdriver'");
    expect(feed).toContain('micro_task_fraud_blocked');
    expect(feed).toContain('navigator.webdriver === true');
    // Both start (activity) and launch must carry the same headers.
    expect(feed.match(/\.\.\.microTaskFraudHeaders\(\)/g)).toHaveLength(2);
    expect(feed).toContain('payload.code === MICRO_TASK_FRAUD_BLOCKED');
    expect(feed).toContain('body.code === MICRO_TASK_FRAUD_BLOCKED');
    expect(feed).toContain(
      "if ('blocked' in answer && answer.blocked) return refused(answer.blocked, false);"
    );
  });

  it('shows credited Diamonds and a listed deadline from the feed, never a guessed clock', () => {
    const progress = readFileSync('src/components/lobby/MicroTaskProgressRow.tsx', 'utf8');
    expect(progress).toMatch(/Credited/);
    expect(progress).toMatch(/No Deadline Listed/);
    expect(progress).toMatch(/deadlineListed === true/);
    expect(feed).toMatch(/creditedDiamonds/);
    expect(feed).toMatch(/timeLeftWords/);
    expect(feed).toMatch(/deadlineListed/);
  });

  it('pins the missing-credit button, ticket fields and Holds list from the feed', () => {
    const progress = readFileSync('src/components/lobby/MicroTaskProgressRow.tsx', 'utf8');
    expect(feed).toContain("I Finished It But Didn't Get Paid");
    expect(menu).toContain('MISSING_CREDIT_BUTTON');
    expect(progress).toContain('MISSING_CREDIT_BUTTON');
    expect(menu).not.toContain('Report Missing Diamonds');
    expect(progress).not.toContain('Report Missing Diamonds');
    expect(feed).toContain('ticketStatusWords');
    expect(feed).toContain('source.holds');
    expect(feed).toContain('answer.payload.ticket');
    expect(menu).toContain('HOLD_EMPTY_WORDS');
    expect(menu).toContain("['holds', 'Holds'");
    expect(menu).not.toMatch(/partner.?support|routedTo/i);
    expect(progress).not.toMatch(/partner.?support|window\.open|target="_blank"/);
  });

  it('never calls raw fetchImpl outside waitedFetch and never puts aria-label on roleless spans', () => {
    // Every fetchImpl( call outside waitedFetch's body must go through waitedFetch
    const rawFetchCalls = feed.match(/\bfetchImpl\(/g) ?? [];
    expect(rawFetchCalls).toHaveLength(1);

    // No roleless <span> with aria-label. The streak pill moved to MicroTasksSection
    // after the pass-2 audit, so that file is scanned too.
    const progress = readFileSync('src/components/lobby/MicroTaskProgressRow.tsx', 'utf8');
    const section = readFileSync('src/components/lobby/MicroTasksSection.tsx', 'utf8');
    for (const src of [menu, card, progress, section]) {
      const spans = src.match(/<span\b[^>]*aria-label=[^>]*>/g) ?? [];
      for (const tag of spans) {
        expect(tag).toMatch(/\brole=/);
      }
    }
  });

  it('drains the live save queue after every answer, including a press made mid-flight', () => {
    const send = feed.match(/export async function sendPendingSaves[\s\S]*?\n\}/)?.[0] ?? '';
    expect(send).toContain('readPendingSaves(userId)');
    expect(send).toMatch(/while \(true\)/);
    expect(send).toContain('attempted.has');
    expect(menu).toContain('pendingDrain');
  });
});
