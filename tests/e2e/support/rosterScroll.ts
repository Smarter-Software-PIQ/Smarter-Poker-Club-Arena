// A long name or additional readings can make any individual card taller.
// Place the leading edge inside player 11 using its actual mounted position.
export function scrollToEleventhPlayer(node: HTMLElement) {
  const target = node.querySelector<HTMLElement>('[role="listitem"][aria-posinset="11"]');
  if (!target) throw new Error('The roster did not mount the eleventh player');
  const top =
    target.getBoundingClientRect().top - node.getBoundingClientRect().top - node.clientTop;
  node.scrollTop = Math.ceil(node.scrollTop + top);
  node.dispatchEvent(new Event('scroll'));
}

/** The player at the top edge of the roster, and how far their card is scrolled past it. */
export function playerAtTop(viewport: HTMLElement): { alias: string; past: number } | null {
  const top = viewport.getBoundingClientRect().top;
  for (const row of viewport.querySelectorAll<HTMLElement>('[role="listitem"]')) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= top) continue;
    return {
      alias: row.querySelector('.member-alias')?.textContent?.trim() ?? '',
      past: Math.round(top - box.top),
    };
  }
  return null;
}
