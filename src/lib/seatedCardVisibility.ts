/**
 * IS A SEATED CARD ON SCREEN (2026-12-31)
 *
 * Player Management re-reads the club's live answer once a minute. While a
 * seated member's card is actually on screen its stack is worth showing
 * sooner, so the page asks for a read every quarter minute for exactly that
 * long (setClubLiveFastRefresh, src/lib/clubLiveSeats.ts). This file only
 * counts: each seated card's table strip registers its element here, one
 * shared IntersectionObserver says which are on screen, and listeners hear
 * when "at least one" starts or stops being true. A browser without
 * IntersectionObserver counts none, and the page stays on the minute clock.
 */
type Listener = (anyVisible: boolean) => void;

const onScreen = new Set<Element>();
const listeners = new Set<Listener>();
let observer: IntersectionObserver | null = null;
let said = false;

/** The quarter-minute clock runs only for a visible card in a visible tab. */
export function fastRefreshWanted(visibleCards: number, tabVisible: boolean): boolean {
  return tabVisible && visibleCards > 0;
}

function tell(): void {
  const any = onScreen.size > 0;
  if (any === said) return;
  said = any;
  for (const listener of [...listeners]) listener(any);
}

function ensureObserver(): IntersectionObserver | null {
  if (observer) return observer;
  const Ctor = (globalThis as { IntersectionObserver?: typeof IntersectionObserver })
    .IntersectionObserver;
  if (typeof Ctor !== 'function') return null;
  observer = new Ctor((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) onScreen.add(entry.target);
      else onScreen.delete(entry.target);
    }
    tell();
  });
  return observer;
}

/** Register one seated card's element. Returns the unregister. */
export function observeSeatedCard(element: Element | null): () => void {
  const watching = element ? ensureObserver() : null;
  if (!element || !watching) return () => undefined;
  watching.observe(element);
  return () => {
    watching.unobserve(element);
    if (onScreen.delete(element)) tell();
  };
}

/** Hear when "at least one seated card is on screen" changes; told the current answer at once. */
export function watchSeatedCardsOnScreen(listener: Listener): () => void {
  listeners.add(listener);
  listener(said);
  return () => listeners.delete(listener);
}

/** Test seam. */
export function resetSeatedCardVisibilityForTests(): void {
  observer?.disconnect();
  observer = null;
  onScreen.clear();
  listeners.clear();
  said = false;
}
