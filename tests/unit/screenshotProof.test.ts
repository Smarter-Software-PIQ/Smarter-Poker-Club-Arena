import { afterEach, expect, it, vi } from 'vitest';

const raster = vi.hoisted(() => ({ decode: vi.fn() }));
vi.mock('../../src/utils/compressImageForUpload', async (real) => ({
  ...(await real<typeof import('../../src/utils/compressImageForUpload')>()),
  decodeRaster: raster.decode,
}));
import { PROOF_MAX_BYTES, screenshotProof } from '../../src/utils/screenshotProof';

afterEach(() => vi.restoreAllMocks());
function canvasGiving(sizes: number[]) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
    toDataURL: vi.fn(() => `data:image/jpeg;base64,${'A'.repeat(sizes.shift() ?? 0)}`),
  };
  vi.spyOn(document, 'createElement').mockReturnValue(canvas as never);
  return canvas;
}
const picture = (width: number, height: number) => ({
  source: {},
  width,
  height,
  release: vi.fn(),
});
const file = new Blob(['x'], { type: 'image/png' });
const tooBig = Math.ceil((PROOF_MAX_BYTES * 4) / 3) + 8;

it('makes a JPEG no longer than 1600 on a side, and smaller again when it is too heavy', async () => {
  raster.decode.mockResolvedValue(picture(1290, 2796));
  const canvas = canvasGiving([tooBig, 400]);
  expect(await screenshotProof(file)).toMatch(/^data:image\/jpeg;base64,A{400}$/);
  expect([canvas.width, canvas.height]).toEqual([738, 1600]);
  expect(canvas.toDataURL).toHaveBeenCalledTimes(2);
});

it('answers null for what is not a picture or cannot be made small enough', async () => {
  raster.decode.mockResolvedValue(null);
  expect(await screenshotProof(file)).toBeNull();
  raster.decode.mockRejectedValue(new Error('bad'));
  expect(await screenshotProof(file)).toBeNull();
  raster.decode.mockResolvedValue(picture(100, 100));
  canvasGiving([tooBig, tooBig, tooBig]);
  expect(await screenshotProof(file)).toBeNull();
});
