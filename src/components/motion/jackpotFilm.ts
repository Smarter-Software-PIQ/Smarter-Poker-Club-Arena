import JackpotFilmWorker from './jackpotFilm.worker.ts?worker';

// A software WebGL renderer can spend seconds compiling the first jackpot
// frame. Keep that work off the thread which paints the hand and expires the
// payout notice. The visible canvas stays on the page so sharing still works.
export function startJackpotFilm(
  host: HTMLElement,
  data: { name?: string; total?: string; share?: string },
  start: number,
  ready: () => void,
  fallback: () => void
): (() => void) | undefined {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return;
  const canvas = document.createElement('canvas');
  const sink = canvas.getContext('bitmaprenderer');
  if (!sink) return;
  let worker: Worker;
  try {
    worker = new JackpotFilmWorker();
  } catch {
    // Embedded web views and strict worker policies retain the original film.
    return;
  }
  let closed = false;
  let request = 0;
  const stop = () => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(request);
    worker.terminate();
    canvas.remove();
  };
  const recover = () => {
    if (closed) return;
    stop();
    fallback();
  };
  worker.onmessageerror = recover;
  worker.onerror = recover;
  worker.onmessage = ({ data: message }) => {
    const frame: ImageBitmap | undefined = message?.frame;
    if (closed) {
      frame?.close();
      return;
    }
    if (!frame) return recover();
    const first = !canvas.parentNode;
    try {
      if (first) {
        canvas.width = frame.width;
        canvas.height = frame.height;
        host.append(canvas);
      }
      sink.transferFromImageBitmap(frame);
      if (first) ready();
    } catch {
      frame.close();
      recover();
      return;
    }
    // Request only after presentation. A slow draw drops elapsed frames,
    // never queues them behind the current hand or extends the score.
    if (!message.finished) {
      request = requestAnimationFrame(() => {
        if (closed) return;
        try {
          worker.postMessage({ seconds: (performance.now() - start) / 1000 });
        } catch {
          recover();
        }
      });
    }
  };
  try {
    worker.postMessage({ data: { name: data.name, total: data.total, share: data.share } });
  } catch {
    stop();
    return;
  }
  return stop;
}
