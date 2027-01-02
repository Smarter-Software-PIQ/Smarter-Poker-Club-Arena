// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { seatLayer } from '../src/components/table/tableGeometry';
import { seatLayoutFor } from '../src/lib/tableSeatGeometry';
import { recessLiftedAvatars } from '../src/lib/avatarUnderFrameAbove';

// Dan 2027-01-02: "if for some reason there is a 'taller' avatar ... any and
// all avatar pop ups are 'recessed under the frame above it. never overlapping
// the frame above it."
const read = (path: string) => readFileSync(path, 'utf8');

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

function seat(z: number, art: DOMRect, frame: DOMRect) {
  const wrapper = document.createElement('div');
  wrapper.className = 'seat-wrapper';
  wrapper.style.zIndex = String(z);
  wrapper.innerHTML =
    '<div class="seat__avatar"><img class="seat__avatar-img"></div><div class="seat__info"></div>';
  const at = (selector: string, rect: DOMRect) => {
    const element = wrapper.querySelector<HTMLElement>(selector)!;
    element.getBoundingClientRect = () => rect;
    return element;
  };
  const avatar = at('.seat__avatar', art);
  at('.seat__avatar-img', art);
  at('.seat__info', frame);
  return { wrapper, avatar };
}

describe('a tall avatar passes under the name frame above it', () => {
  beforeEach(() => document.body.replaceChildren());

  it('every ring paints a higher chair over every chair below it on its side', () => {
    for (let seats = 2; seats <= 10; seats += 1) {
      const ring = seatLayoutFor(seats);
      for (const a of ring)
        for (const b of ring)
          if (a.y < b.y && b.y < 100 && a.x < 50 === b.x < 50 && b.y - a.y > 2)
            expect(seatLayer(a.y), JSON.stringify({ seats, a, b })).toBeGreaterThan(seatLayer(b.y));
    }
    for (const y of [56.5, 58, 61]) {
      expect(seatLayer(y)).toBeLessThan(seatLayer(25));
      expect(seatLayer(y)).toBeGreaterThan(seatLayer(83.5));
      expect(seatLayer(y)).toBeGreaterThan(seatLayer(95));
    }
  });

  it('the live table and the replay both paint by row', () => {
    expect(read('src/pages/TablePage.tsx')).toContain("'--seat-layer': seatLayer(pos.y)");
    expect(read('src/components/replay/SharedTableStage.tsx')).toContain(
      "'--seat-layer': seatLayer(spot.y)"
    );
    expect(read('src/pages/TablePage.css')).toMatch(
      /\.seat-wrapper \{[^}]*z-index: var\(--seat-layer, 10\);/
    );
    expect(read('src/hooks/useProtectedCardLayout.ts')).toContain('recessLiftedAvatars(scaler)');
  });

  it('a seat lifted for its cards has the frame above cut out of its avatar, and only then', () => {
    const scaler = document.createElement('div');
    const above = seat(9, box(0, 0, 100, 60), box(0, 60, 100, 40));
    const tall = seat(30, box(0, 80, 100, 150), box(0, 230, 100, 40));
    tall.wrapper.classList.add('seat-wrapper--showing');
    scaler.append(above.wrapper, tall.wrapper);
    document.body.append(scaler);

    recessLiftedAvatars(scaler);
    expect(tall.avatar.dataset.underFrame).toContain('evenodd');
    // The frame occupies y 60-100; in the avatar's own pixels, -20 to 20, plus its ring.
    expect(tall.avatar.dataset.underFrame).toContain('M-2 -22H102V22H-2Z');
    expect(above.avatar.dataset.underFrame).toBeUndefined();

    tall.wrapper.style.zIndex = '8';
    tall.wrapper.classList.remove('seat-wrapper--showing');
    recessLiftedAvatars(scaler);
    expect(tall.avatar.dataset.underFrame).toBeUndefined();
  });
});
