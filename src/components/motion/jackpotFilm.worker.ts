import { create } from './bbj.js';

let film: Awaited<ReturnType<typeof create>> | undefined;
const canvas = new OffscreenCanvas(1080, 1920);
self.onmessage = async ({ data }) => {
  try {
    if (!film) film = await create(data.data, {}, canvas);
    const seconds = Math.min(data.seconds ?? 0, 10.96);
    film.draw(seconds);
    const frame = canvas.transferToImageBitmap();
    self.postMessage({ frame, finished: seconds >= 10.96 }, { transfer: [frame] });
  } catch {
    // The host terminates this worker and uses its native canvas renderer.
    self.postMessage({ error: true });
  }
};
