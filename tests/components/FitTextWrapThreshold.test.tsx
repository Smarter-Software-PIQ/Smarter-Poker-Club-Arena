import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFitText } from '../../src/components/lobby/game-cards/useFitText';

let frames: Map<number, FrameRequestCallback>;
let frameId: number;

beforeEach(() => {
  frames = new Map();
  frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function paint() {
  act(() => {
    const ready = [...frames.values()];
    frames.clear();
    for (const callback of ready) callback(0);
  });
}

function Label({ wrapBelow }: { wrapBelow?: number }) {
  const ref = useFitText<HTMLSpanElement>('Satellite Into Nightly 20K', 1, 0.5, {
    wrapBelow,
    maxLines: 2,
  });
  return (
    <div style={{ width: '100px' }}>
      <span ref={ref}>Satellite Into Nightly 20K</span>
    </div>
  );
}

/**
 * A title is only two percent too wide on one line, while two lines fit at
 * the designed size. The browser regression separately measures the real
 * satellite title, font and 378px card; this isolates the hook's preference.
 */
function measuredLayout({ naturalWidth = 102, wrappedBase = 20 } = {}) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return naturalWidth * Number(this.style.getPropertyValue('--fit') || 1);
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 100, 40)
  );
  const nativeStyle = getComputedStyle;
  vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string | null) => {
    const style = nativeStyle(element, pseudo);
    if (!(element instanceof HTMLSpanElement)) return style;
    return new Proxy(style, {
      get(target, property) {
        if (property === 'fontSize') {
          const base = element.dataset.fitWrap === 'true' ? wrappedBase : 20;
          return `${base * Number(element.style.getPropertyValue('--fit') || 1)}px`;
        }
        return Reflect.get(target, property, target);
      },
    });
  });
  vi.spyOn(document, 'createRange').mockReturnValue({
    selectNodeContents() {},
    getClientRects: () => [new DOMRect(0, 0, 80, 20), new DOMRect(0, 20, 60, 20)],
  } as unknown as Range);
}

describe('a strict wrap threshold preserves the shared title size', () => {
  it('keeps full-size wrapping even when it gains less than five percent', () => {
    measuredLayout();
    const view = render(<Label wrapBelow={1} />);
    paint();
    const label = view.getByText('Satellite Into Nightly 20K');
    expect(label.style.getPropertyValue('--fit')).toBe('1');
    expect(label.dataset.fitWrap).toBe('true');
    expect(parseFloat(getComputedStyle(label).fontSize)).toBe(20);
  });

  it.each([undefined, 0.99])(
    'keeps the existing one-line preference for wrapBelow=%s',
    (wrapBelow) => {
      measuredLayout();
      const view = render(<Label wrapBelow={wrapBelow} />);
      paint();
      const label = view.getByText('Satellite Into Nightly 20K');
      expect(label.dataset.fitWrap).toBeUndefined();
      expect(parseFloat(getComputedStyle(label).fontSize)).toBeGreaterThan(19);
      expect(parseFloat(getComputedStyle(label).fontSize)).toBeLessThan(20);
      expect(label.scrollWidth).toBeLessThanOrEqual(100);
    }
  );

  it('does not select a wrapped face smaller than the fitted one-line face', () => {
    measuredLayout({ wrappedBase: 18 });
    const view = render(<Label wrapBelow={1} />);
    paint();
    const label = view.getByText('Satellite Into Nightly 20K');
    expect(label.dataset.fitWrap).toBeUndefined();
    expect(parseFloat(getComputedStyle(label).fontSize)).toBeGreaterThan(19);
    expect(label.scrollWidth).toBeLessThanOrEqual(100);
  });

  it('leaves an already fitting title on one line at full size', () => {
    measuredLayout({ naturalWidth: 90 });
    const view = render(<Label wrapBelow={1} />);
    paint();
    const label = view.getByText('Satellite Into Nightly 20K');
    expect(label.style.getPropertyValue('--fit')).toBe('1');
    expect(label.dataset.fitWrap).toBeUndefined();
    expect(parseFloat(getComputedStyle(label).fontSize)).toBe(20);
  });
});
