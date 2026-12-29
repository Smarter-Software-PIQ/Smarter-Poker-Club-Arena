// Compute once on entry and on geometry changes, never inside pointermove.
export function placeRiver(host: HTMLElement, popup: HTMLElement, table: Element | null) {
  const rect = table?.getBoundingClientRect();
  const left = Math.max(0, rect?.left ?? 0),
    top = Math.max(0, rect?.top ?? 0);
  const width = Math.max(1, Math.min(innerWidth, rect?.right ?? innerWidth) - left);
  const height = Math.max(1, Math.min(innerHeight, rect?.bottom ?? innerHeight) - top);
  const origin = host.getBoundingClientRect();
  const obstacles = Array.from(
    table?.querySelectorAll(
      '.community-cards__card,.pot-area,.seat__cards,.hero-cards,.seat__stack,.all-in-equity'
    ) ?? [],
    (el) => el.getBoundingClientRect()
  ).filter((r) => r.width > 0 && r.height > 0);
  const max = Math.min(258, width * 0.56, Math.max(1, (height - 114) / 1.4));
  let best = { x: left + width / 2, y: top + height / 2, size: max, score: Infinity };
  for (const factor of [1, 0.88, 0.76, 0.64]) {
    const size = max * factor,
      w = size / 2 + 7,
      h = size * 0.7 + 54;
    for (const u of [0.5, 0.15, 0.85, 0, 1, 0.32, 0.68]) {
      for (const v of [0.5, 0.25, 0.75, 0, 1]) {
        const x = left + w + (width - 2 * w) * u,
          y = top + h + (height - 2 * h) * v;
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
  const { x, y, size } = best;
  Object.assign(popup.style, { width: size + 'px', left: x + 'px', top: y + 'px' });
  popup.style.setProperty('--origin-x', origin.left + origin.width / 2 - x + 'px');
  popup.style.setProperty('--origin-y', origin.top + origin.height / 2 - y + 'px');
  popup.style.setProperty(
    '--origin-scale',
    String(Math.max(0.1, Math.min(1, origin.width / size)))
  );
}
