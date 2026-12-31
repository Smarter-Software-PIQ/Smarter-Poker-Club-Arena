// The reward pages are written in English and shown in Spanish to a player whose saved
// or browser language is Spanish. English is the fallback, so a forgotten sentence would
// not break anything: it would quietly leave one English line on a Spanish page. This
// reads every sentence the opted-in screens can draw and fails on one without Spanish.
import { readFileSync, readdirSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));
import { setLocale } from '../src/i18n';
import * as es from '../src/lib/rewardText/es';
import {
  rewardItemNames,
  rewardLocale,
  rewardText,
  useRewardLanguage,
} from '../src/lib/rewardText/translate';
import { DailyRewardsNav } from '../src/components/daily-bonus/DailyRewardsNav';
import { CheckInHero, RewardCalendar } from '../src/components/member-rewards/RewardCalendar';
import { goalLine } from '../src/components/member-rewards/diamondGoal';
import type { Award, Pilot } from '../src/components/member-rewards/memberRewards';

const folder = 'src/components/member-rewards/';
const screens = [
  ...readdirSync(folder)
    // Drawn on the profile, lobby and hand history, which are English pages.
    .filter(
      (name) =>
        name.endsWith('.tsx') && !/^(WornRewards|LobbyRewardReady|RewardDesk)\.tsx$/.test(name)
    )
    .map((name) => folder + name),
  'src/components/daily-bonus/DailyRewardsNav.tsx',
];
const catalog: Award[] = JSON.parse(
  readFileSync('public/rewards/daily-v2/catalog.json', 'utf8')
).index;

/** Read by platform staff, who work in English. Everything else a player can see. */
const staffOnly = new Set(
  `30-Day Issuance Simulator|Terms v|New Members Claiming Every Day And Completing Every Mission. Assumes Unchanged Tiers And Full Platform Allowance.
Standard / VIP|Missions|Diamonds Per Day|30-Day Caps|Standard|Use Whole Counts Up To 1,000,000|Promotional Diamonds|Plan A Drop
Platform Staff Review Each Proposal Before Publication. One Permanent Cosmetic Per Eligible Member, With No Chip Or Diamond Cost. Existing Owners Skip This Drop.
Event Name|Permanent Reward|Required Receipt|First Day|Last Day|Days Needed|Copies Available
Chicago Dates, Up To 90 Days. Receipts From The First Day Count. Terms Lock When Saved.|Save For Review|Last 30 Reward Dates
Members|At Cap|Issuer Failures|No Receipts In This Period.|Activate The Full Reward Calendar To Use The Issuance Simulator.
Open Receipt Reports|(Oldest First)|Member|Receipt|No Funding Decision|Shared Hub And Arena Check-In|Journal|Totals Match|Review Difference
Reply To Member|Closing A Report Never Adjusts A Balance. Use The Adjustment Review Process For Any Correction.|Resolve Report
Last 50 Staff And Support Actions|Proposal Saved For Staff Review.|Change Recorded.|Reward Management|Newer Drops|Older Drops|Published|Unpublished|Pause|Publish|Drop`.split(
    /[|\n]/
  )
);
/** Machine words, and the two languages' own names for themselves. */
const notCopy = new Set([
  'Authorization',
  'Bearer',
  'BALANCE_UPDATED',
  'UTC',
  'Lifetime Milestone',
  'Engraved Recognition',
  'Invalid event response',
  'Request unavailable',
  'Sign in again',
  'English',
  'Español',
]);

type Sentence = { text: string; joined: boolean };
function sentences(file: string): Sentence[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), 99, true, 4);
  const out: Sentence[] = [];
  const skip = (node: ts.Node) =>
    ts.isImportDeclaration(node) ||
    ts.isTypeNode(node) ||
    (ts.isJsxAttribute(node) &&
      /^(className|src|href|to|key|value|name|type|rel)$/.test(node.name.getText())) ||
    (ts.isBinaryExpression(node) && /^[!=]==$/.test(node.operatorToken.getText()));
  const visit = (node: ts.Node, joined: boolean) => {
    if (skip(node)) {
      // A comparison may still choose between two sentences; only its own words are not copy.
      return;
    }
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node))
      out.push({ text: node.text, joined: joined && !ts.isJsxText(node) });
    const plus = ts.isBinaryExpression(node) && node.operatorToken.getText() === '+';
    ts.forEachChild(node, (child) => visit(child, joined || plus));
  };
  visit(source, false);
  return out
    .flatMap(({ text, joined }) =>
      text.split('·').map((part) => ({
        text: part.replace(/\s+/g, ' ').replace(/^[\s.✓★]+|[\s›✓]+$/g, ''),
        joined,
      }))
    )
    .filter(
      ({ text }) =>
        /(^|[\s(‘“])[A-Z][A-Za-z’'-]+/.test(text) &&
        !/^[\w-]*\/|\.webp$|^[A-Z][\w]*(-[A-Z]\w*)+$(?<!Check-In|Check-Ins)/.test(text)
    )
    .filter(({ text }) => !notCopy.has(text) && !staffOnly.has(text));
}
const keys = Object.keys(es.text);
const known = (text: string) =>
  text in es.text ||
  text in es.ranks ||
  catalog.some((item) => item.label === text) ||
  text.replace(/\d[\d,]*/g, '#') in es.text;

function Language() {
  useRewardLanguage();
  return null;
}
async function speak(locale: 'en' | 'es') {
  setLocale(locale);
  render(<Language />);
  await act(async () => {
    await import('../src/lib/rewardText/es');
  });
}
beforeEach(() => {
  localStorage.clear();
  rewardItemNames(catalog);
});
afterEach(() => {
  cleanup();
  setLocale('en');
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the reward pages read in Spanish', () => {
  it.each(screens)('%s is translated, and every sentence in it has Spanish', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(
      /^\/\*\* @jsxImportSource \.\.\/\.\.\/lib\/rewardText \*\/|\{say\(label\)\}/
    );
    const missing = sentences(file)
      .filter(
        ({ text, joined }) =>
          !known(text) &&
          !(
            joined &&
            keys.some((key) => key.includes(text.replace(/\d+/g, '#')) || key.includes(text))
          )
      )
      .map(({ text }) => text);
    expect([...new Set(missing)], 'add these to src/lib/rewardText/es.ts').toEqual([]);
  });
  it('has Spanish for the messages the rewards client raises', () => {
    const missing = sentences(folder + 'memberRewards.ts').filter(({ text }) => !known(text));
    expect(missing.map(({ text }) => text)).toEqual([]);
  });
  it('names and describes every catalog item in Spanish, by id', async () => {
    await speak('es');
    expect(catalog.filter(({ id }) => !es.items[id]).map(({ id }) => id)).toEqual([]);
    expect(catalog.filter(({ desc }) => rewardText(desc) === desc).map(({ desc }) => desc)).toEqual(
      []
    );
  });
  it('keeps every value a sentence carries, and uses no empty text', () => {
    const marks = (text: string) => (text.match(/[#^~@]/g) ?? []).sort().join('');
    for (const [english, spanish] of Object.entries(es.text)) {
      expect(spanish?.trim(), english).toBeTruthy();
      expect(marks(spanish!), english).toBe(marks(english));
    }
  });
  it('puts numbers, dates and item names where Spanish wants them', async () => {
    await speak('es');
    expect(rewardText('Day 3 Of 7 · Check-In Pays 1,200 Diamonds')).toBe(
      'Día 3 De 7 · El Registro Paga 1,200 Diamantes'
    );
    expect(rewardText('You Missed December 30. A Streak Shield Forgives It.')).toBe(
      'Faltaste El 30 De Diciembre. Un Escudo De Racha Lo Perdona.'
    );
    expect(rewardText('Inspect Royal Dealer Button')).toBe('Ver Botón De Repartidor Real');
    expect(rewardText('Pair At Level 5 · 40 XP To Your Next Level.')).toBe(
      'Pareja En El Nivel 5 · 40 XP Para Tu Próximo Nivel.'
    );
    expect(
      rewardText(goalLine(100, [{ feature: 'card_back_carbon', diamond_cost: 150 }], [])!)
    ).toMatch(/^Te Faltan 50 Diamantes Para El Dorso \w/);
    expect(rewardText('KINGS CLUB New Year Drop')).toBe('KINGS CLUB New Year Drop');
  });
  it('is wired into the page the player opens', () => {
    const read = (name: string) => readFileSync(folder + name, 'utf8');
    expect(read('RewardGateway.tsx')).toContain('useRewardLanguage();');
    expect(read('RewardGateway.tsx')).toContain('rewardItemNames(art.index)');
    expect(read('MemberRewardCard.tsx')).toContain('say={rewardText}');
  });
  it('draws the page in Spanish, marked as Spanish, and in English for everyone else', async () => {
    const state = {
      claimed: false,
      day: 3,
      funded: true,
      date: '2026-12-31',
      history: [],
      resetAt: '2099-01-01T06:00:00Z',
      terms: { offer: 10 },
      calendar: { slot: 3, streak: 2, items: ['arena-royal'] },
    } as unknown as Pilot;
    const page = (
      <MemoryRouter>
        <DailyRewardsNav current="bonuses" say={rewardText} />
        <CheckInHero state={state} item={catalog.find((row) => row.id === 'arena-royal')} />
        <RewardCalendar
          state={state}
          award={(id) => catalog.find((row) => row.id === id)}
          inspect={() => undefined}
          history={() => undefined}
        />
      </MemoryRouter>
    );
    await speak('es');
    render(page);
    expect(screen.getByText('Misiones')).toBeTruthy();
    expect(screen.getByText('10 Diamantes').getAttribute('lang')).toBe('es');
    expect(screen.getAllByText('Botón De Repartidor Real').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /^Día 1 · Botón De Repartidor Real/ })).toBeTruthy();
    cleanup();
    await speak('en');
    render(page);
    expect(screen.getByText('Missions')).toBeTruthy();
    expect(screen.getByText('10 Diamonds').hasAttribute('lang')).toBe(false);
  });
  it('follows the browser until a language is saved', () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('es-MX');
    expect(rewardLocale()).toBe('es');
    setLocale('en');
    expect(rewardLocale()).toBe('en');
  });
});
