/**
 * A player's name stays on one line (Dan, 2026-12-31: "MAKE SURE THAT THE
 * USERNAME IS ALWAYS ONE LINE, NEVER 2 LINES. REDUCE THE SIZE IF YOU HAVE TO").
 *
 * CSS cannot size text to the room it has, so the stylesheet holds the name on
 * one line (`white-space: nowrap`) and this shrinks the type until the line's
 * contents fit it. It acts only where the stylesheet asked for one line, so a
 * layout that lets the name wrap (desktop) is left exactly as it is.
 */
export const NAME_FLOOR_PX = 9;

export function fitNameToLine(line: HTMLElement, selector = '.member-alias'): void {
  const name = line.querySelector<HTMLElement>(selector);
  if (!name) return;
  name.style.fontSize = '';
  if (getComputedStyle(name).whiteSpace !== 'nowrap') return;
  // The name is the only thing on its line that gives way (the Online mark
  // keeps its width), so its own box is the room it has.
  const room = name.clientWidth;
  if (room <= 0 || name.scrollWidth <= room) return;
  const base = parseFloat(getComputedStyle(name).fontSize);
  if (!Number.isFinite(base) || base <= NAME_FLOOR_PX) return;
  let size = Math.max(NAME_FLOOR_PX, Math.floor((room / name.scrollWidth) * base * 2) / 2);
  name.style.fontSize = `${size}px`;
  // Letter spacing and a note mark do not scale with the type: step down to fit.
  while (size > NAME_FLOOR_PX && name.scrollWidth > name.clientWidth) {
    size -= 0.5;
    name.style.fontSize = `${size}px`;
  }
}
