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
  // Soft vertical-only avoidance: keep hero's own hole cards and action bar
  // readable below the centered card, without ever pushing the card off-center
  // to dodge the community board or pot in the middle of the felt.
  const softObstacles = Array.from(
    table?.querySelectorAll('.hero-cards,.action-panel,.action-buttons,.time-bank') ?? [],
    (el) => el.getBoundingClientRect()
  ).filter((r) => r.width > 0 && r.height > 0);

  const portrait = height > width * 1.15;
  const widthShare = portrait ? 0.52 : 0.44;
  const maxWidth = portrait ? 248 : 268;
  const max = Math.min(
    maxWidth,
    width - 14,
    Math.max(88, width * widthShare),
    Math.max(1, (height - 114) / 1.4)
  );
  // Thumb-safe focal point: horizontally dead-center on the table, slightly
  // above vertical midpoint on portrait phones so a dragging thumb does not
  // cover exposed pips or hero hole cards.
  const targetV = portrait ? 0.45 : 0.48;
  const centerX = left + width / 2;
  const fitsControls = (x: number, y: number, w: number, h: number) =>
    !controls.some((r) => r.left < x + w && r.right > x - w && r.top < y + h && r.bottom > y - h);
  const softPenalty = (x: number, y: number, w: number, h: number) => {
    let penalty = 0;
    for (const r of softObstacles) {
      const overlap =
        Math.max(0, Math.min(r.right, x + w) - Math.max(r.left, x - w)) *
        Math.max(0, Math.min(r.bottom, y + h) - Math.max(r.top, y - h));
      penalty += (6 * overlap) / (r.width * r.height);
    }
    return penalty;
  };

  let best = { x: centerX, y: top + height * targetV, size: max, score: Infinity };
  // Phase 1: Always keep the card horizontally centered (u = 0.5).
  for (const factor of [1, 0.92, 0.84, 0.74, 0.64]) {
    const size = max * factor,
      w = size / 2 + 7,
      h = size * 0.7 + 54;
    if (size < 80) continue;
    for (const v of [targetV, 0.5, 0.42, 0.36, 0.56, 0.28, 0.64, 0.18, 0.76, 0, 1]) {
      const y = top + h + (height - 2 * h) * v;
      if (!fitsControls(centerX, y, w, h)) continue;
      const score =
        (1 - factor) * 2.2 + Math.abs(v - targetV) * 1.4 + softPenalty(centerX, y, w, h);
      if (score < best.score) best = { x: centerX, y, size, score };
    }
  }
  // Phase 2: Only if a live control physically occupies the entire center column,
  // allow horizontal fallback so we never block an action or chat button.
  if (!Number.isFinite(best.score)) {
    for (const factor of [1, 0.88, 0.76, 0.64]) {
      const size = max * factor,
        w = size / 2 + 7,
        h = size * 0.7 + 54;
      if (size < 80) continue;
      for (const u of [0.35, 0.65, 0.2, 0.8, 0, 1]) {
        for (const v of [targetV, 0.5, 0.25, 0.75, 0, 1]) {
          const x = left + w + (width - 2 * w) * u,
            y = top + h + (height - 2 * h) * v;
          if (!fitsControls(x, y, w, h)) continue;
          const score =
            (1 - factor) * 2 + Math.hypot(u - 0.5, v - targetV) + softPenalty(x, y, w, h);
          if (score < best.score) best = { x, y, size, score };
        }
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
  // Scope the radial focal backdrop strictly to this table's own bounding box
  // (never dimming adjacent multi-table tiles) and center the spotlight on the
  // card's exact placed coordinates even when chat or hero cards shift it.
  popup.style.setProperty('--peel-stage-x', left - x + 'px');
  popup.style.setProperty('--peel-stage-y', top - y + 'px');
  popup.style.setProperty('--peel-stage-w', width + 'px');
  popup.style.setProperty('--peel-stage-h', height + 'px');
  popup.style.setProperty('--peel-spot-x', (((x - left) / width) * 100).toFixed(2) + '%');
  popup.style.setProperty('--peel-spot-y', (((y - top) / height) * 100).toFixed(2) + '%');
  return true;
}
