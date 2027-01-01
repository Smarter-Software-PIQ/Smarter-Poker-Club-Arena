import { useEffect, useState } from 'react';
import { getLocale, onLocaleChange } from '../../i18n';

/**
 * Spanish for the reward pages. English is the source text in the components and stays
 * the fallback: a sentence without a translation is shown exactly as it was written.
 * A file opts in with `@jsxImportSource ../../lib/rewardText`.
 */
type Spanish = typeof import('./es');
let spanish: Spanish | null = null;
/** English item label to item id, from the reward catalog, so names are translated by id. */
const itemIds = new Map<string, string>();
export function rewardItemNames(items: readonly { id: string; label: string }[]) {
  for (const item of items) itemIds.set(item.label, item.id);
}

/** The player's saved language, or the browser's while none is saved. */
export function rewardLocale(): 'en' | 'es' {
  try {
    if (!localStorage.getItem('club-arena-locale'))
      return /^es\b/i.test(navigator.language || '') ? 'es' : 'en';
  } catch {
    // A blocked store has no saved choice.
  }
  return getLocale() === 'es' ? 'es' : 'en';
}
/** Each language in its own words, as a player looking for it would read it. */
export const rewardLanguages = [
  ['en', 'English'],
  ['es', 'Español'],
] as const;
export const rewardSpanish = () => (rewardLocale() === 'es' ? spanish : null);

/** Redraws the caller when the language changes or its text arrives. */
export function useRewardLanguage() {
  const [, redraw] = useState(0);
  useEffect(() => {
    let active = true;
    const update = () => {
      if (active) redraw((n) => n + 1);
    };
    const load = () => {
      if (rewardLocale() !== 'es' || spanish) return;
      void import('./es')
        .then((text) => {
          spanish = text;
          update();
        })
        .catch(() => undefined);
    };
    load();
    const stop = onLocaleChange(() => {
      update();
      load();
    });
    return () => {
      active = false;
      stop();
    };
  }, []);
}

const months =
  'January|February|March|April|May|June|July|August|September|October|November|December';
const variable = new RegExp(
  `(?:${months}) \\d{1,2}\\b|\\b(?:${months})\\b|\\d[\\d,]*(?:\\.\\d+)?`,
  'g'
);

function phrase(text: string, es: Spanish): string {
  const whole = es.text[text] ?? itemName(text, es);
  if (whole) return whole;
  const plain = fill(text, es);
  if (plain) return plain;
  // An item's name inside a sentence: "Inspect Royal Dealer Button".
  let found = '';
  for (const label of itemIds.keys())
    if (label.length > found.length && text.includes(label)) found = label;
  for (const label of Object.keys(es.ranks))
    if (label.length > found.length && text.startsWith(label + ' ')) found = label;
  if (!found) return text;
  return (
    fill(text.replace(found, '@'), es)?.replace('@', () => itemName(found, es) ?? found) ?? text
  );
}
/** The Spanish for a sentence that carries numbers or dates, with them put back. */
function fill(text: string, es: Spanish) {
  const values: string[] = [];
  const pattern = text.replace(variable, (value) => {
    values.push(value);
    return /^[A-Z]/.test(value) ? (/\d/.test(value) ? '^' : '~') : '#';
  });
  return (es.text[pattern] ?? open(pattern, es))?.replace(/[#^~]/g, () => {
    const [month, day] = (values.shift() ?? '').split(' ');
    const name = es.months[month];
    return name ? (day ? `${day} De ${name}` : name) : month;
  });
}
/** A sentence around a product name that stays in English: "The Dragon Card Back". */
function open(pattern: string, es: Spanish) {
  for (const [english, spanish] of Object.entries(es.open)) {
    const [head, tail] = english.split('*');
    if (pattern.startsWith(head) && pattern.endsWith(tail))
      return spanish?.replace('*', () => pattern.slice(head.length, -tail.length));
  }
  return undefined;
}
function itemName(label: string, es: Spanish) {
  return es.items[itemIds.get(label) ?? ''] ?? es.ranks[label];
}

export function rewardText(value: string): string {
  const es = rewardSpanish();
  if (!es || !/[A-Za-z]/.test(value)) return value;
  // Sentences are joined with a middle dot, and may carry marks or spaces at either end.
  return value
    .split(/(\s*·\s*)/)
    .map((part) => {
      const [, before, words, after] = /^([\s.✓★]*)([^]*?)([\s›✓]*)$/.exec(part) ?? [];
      return words ? before + phrase(words.replace(/\s+/g, ' '), es) + after : part;
    })
    .join('');
}

const fields = ['title', 'alt', 'placeholder', 'aria-label', 'summary', 'context'];
/** Translates what a player reads. Values, routes, handlers and model data are never touched. */
export function rewardProps<P>(type: unknown, props: P): P {
  if (!rewardSpanish() || !props || typeof props !== 'object') return props;
  const input = props as Record<string, unknown>;
  const output = { ...input };
  let changed = false;
  const read = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const next = value.map(read);
      return next.some((child, i) => child !== value[i]) ? next : value;
    }
    if (typeof value !== 'string') return value;
    const next = rewardText(value);
    if (next !== value) changed = true;
    return next;
  };
  if ('children' in input) output.children = read(input.children);
  for (const field of fields) if (field in input) output[field] = read(input[field]);
  // A screen reader pronounces the words in their own language.
  if (changed && typeof type === 'string' && !input.lang) output.lang = 'es';
  return changed ? (output as P) : props;
}
