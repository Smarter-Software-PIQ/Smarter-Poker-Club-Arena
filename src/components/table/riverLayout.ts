// Compute once on entry and on geometry changes, never inside pointermove.
export function placeRiver(host: HTMLElement, popup: HTMLElement, table: Element | null) {
  const rect = table?.getBoundingClientRect();
  const viewport = window.visualViewport;
  const vx = viewport?.offsetLeft || 0,
    vy = viewport?.offsetTop || 0;
  const style = getComputedStyle(popup);
  const inset = (side: string) => parseFloat(style.getPropertyValue('--river-safe-' + side)) || 0;
  // A temporarily unmeasured felt (including a portal during mount) has
  // no usable bounds yet. Constrain any measured tile to the visible area.
  const measured = rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
  const left = Math.max(vx + inset('left'), measured?.left ?? 0);
  const top = Math.max(vy + inset('top'), measured?.top ?? 0);
  const width =
    Math.min(vx + (viewport?.width || innerWidth) - inset('right'), measured?.right ?? Infinity) -
    left;
  const height =
    Math.min(
      vy + (viewport?.height || innerHeight) - inset('bottom'),
      measured?.bottom ?? Infinity
    ) - top;
  if (width < 96 || height < 230) return false;
  const origin = host.getBoundingClientRect();
  // Action and chat targets must remain reachable. If no usable placement
  // exists, let the host reveal normally instead of covering a live control.
  const controls = Array.from(
    table?.querySelectorAll(
      '.action-btn,.pre-action-btn,.table-chat__input-container,.time-bank button'
    ) ?? [],
    (el) => el.getBoundingClientRect()
  ).filter((r) => r.width > 0 && r.height > 0);
  const obstacles = Array.from(
    table?.querySelectorAll(
      '.community-cards__card,.pot-area,.seat__cards,.hero-cards,.seat__stack,.all-in-equity,.action-panel,.action-buttons,.time-bank'
    ) ?? [],
    (el) => el.getBoundingClientRect()
  ).filter((r) => r.width > 0 && r.height > 0);
  const max = Math.min(
    258,
    width - 14,
    Math.max(80, width * 0.56),
    Math.max(1, (height - 114) / 1.4)
  );
  let best = { x: left + width / 2, y: top + height / 2, size: max, score: Infinity };
  for (const factor of [1, 0.88, 0.76, 0.64]) {
    const size = max * factor,
      w = size / 2 + 7,
      h = size * 0.7 + 54;
    if (size < 80) continue;
    for (const u of [0.5, 0.15, 0.85, 0, 1, 0.32, 0.68]) {
      for (const v of [0.5, 0.25, 0.75, 0, 1]) {
        const x = left + w + (width - 2 * w) * u,
          y = top + h + (height - 2 * h) * v;
        if (
          controls.some(
            (r) => r.left < x + w && r.right > x - w && r.top < y + h && r.bottom > y - h
          )
        )
          continue;
        let score = (1 - factor) * 2 + Math.hypot(u - 0.5, v - 0.5);
        for (const r of obstacles) {
          const overlap =
            Math.max(0, Math.min(r.right, x + w) - Math.max(r.left, x - w)) *
            Math.max(0, Math.min(r.bottom, y + h) - Math.max(r.top, y - h));
          score += (10 * overlap) / (r.width * r.height);
        }
        if (score < best.score) best = { x, y, size, score };
      }
    }
  }
  if (!Number.isFinite(best.score)) return false;
  const { x, y, size } = best;
  popup.dataset.felt = table?.getAttribute('data-felt-theme') ?? '';
  Object.assign(popup.style, { width: size + 'px', left: x + 'px', top: y + 'px' });
  popup.style.setProperty('--origin-x', origin.left + origin.width / 2 - x + 'px');
  popup.style.setProperty('--origin-y', origin.top + origin.height / 2 - y + 'px');
  popup.style.setProperty(
    '--origin-scale',
    String(Math.max(0.1, Math.min(1, origin.width / size)))
  );
  return true;
}
