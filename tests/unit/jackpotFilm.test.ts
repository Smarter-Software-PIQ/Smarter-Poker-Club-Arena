import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { startJackpotFilm } from '../../src/components/motion/jackpotFilm';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const postMessage = vi.fn();
  const terminate = vi.fn();
  const present = vi.fn();
  const ready = vi.fn();
  const fallback = vi.fn();
  const host = document.createElement('div');
  let worker: Worker;
  vi.stubGlobal(
    'Worker',
    class {
      postMessage = postMessage;
      terminate = terminate;
      constructor() {
        worker = this as unknown as Worker;
      }
    }
  );
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    transferFromImageBitmap: present,
  } as ImageBitmapRenderingContext);
  const stop = startJackpotFilm(
    host,
    { name: 'main', total: '1,000', share: '+125' },
    performance.now(),
    ready,
    fallback
  );
  const emit = (data: unknown) => worker!.onmessage!(new MessageEvent('message', { data }));
  return { postMessage, terminate, present, ready, fallback, host, stop, emit };
}

it('owns one frame at a time, presents at full resolution and rejects late frames after dismissal', () => {
  const x = setup();
  expect(x.postMessage).toHaveBeenCalledExactlyOnceWith({
    data: { name: 'main', total: '1,000', share: '+125' },
  });
  expect(x.ready).not.toHaveBeenCalled();
  const frame = { width: 1080, height: 1920, close: vi.fn() };
  x.emit({ frame });
  expect(x.present).toHaveBeenCalledWith(frame);
  expect(x.host.querySelector('canvas')?.height).toBe(1920);
  expect(x.ready).toHaveBeenCalledTimes(1);
  x.stop!();
  x.emit({ frame });
  expect(frame.close).toHaveBeenCalledOnce();
  expect(x.terminate).toHaveBeenCalledOnce();
  expect(x.host.children).toHaveLength(0);
  expect(x.fallback).not.toHaveBeenCalled();
});

it('keeps the original renderer for a refused worker and never restarts it twice', () => {
  const x = setup();
  x.emit({ error: 'Offscreen context unavailable' });
  x.emit({ error: 'late failure' });
  x.stop!();
  expect(x.fallback).toHaveBeenCalledOnce();
  expect(x.terminate).toHaveBeenCalledOnce();
  expect(x.ready).not.toHaveBeenCalled();
});

it('wires the jackpot view to the worker that renders the same film', () => {
  const cinema = readFileSync('src/components/motion/Cinema.tsx', 'utf8');
  const host = readFileSync('src/components/motion/jackpotFilm.ts', 'utf8');
  const worker = readFileSync('src/components/motion/jackpotFilm.worker.ts', 'utf8');
  expect(cinema).toMatch(/kind === 'bbj'\s*\? startJackpotFilm/);
  expect(host).toContain("import JackpotFilmWorker from './jackpotFilm.worker.ts?worker'");
  expect(host).toContain('new JackpotFilmWorker()');
  expect(worker).toContain("import { create } from './bbj.js'");
  expect(worker).toContain('canvas.transferToImageBitmap()');
});

it('keeps a single display and one readiness event until the final frame', () => {
  const x = setup();
  const frame = { width: 1080, height: 1920, close: vi.fn() };
  x.emit({ frame });
  x.emit({ frame, finished: true });
  expect(x.host.children).toHaveLength(1);
  expect(x.present).toHaveBeenCalledTimes(2);
  expect(x.ready).toHaveBeenCalledOnce();
  x.stop!();
});
