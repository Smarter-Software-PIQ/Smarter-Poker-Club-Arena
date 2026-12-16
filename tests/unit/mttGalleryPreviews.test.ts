import { expect, it } from 'vitest';
import { resolve } from 'node:path';
import { stat } from 'node:fs/promises';
import sharp from 'sharp';
import { mttGalleryPreviews } from '../../scripts/mtt-gallery-previews';

const gallery = resolve('src/components/tournament/mtt-art');
async function compile(id: string) {
  const assets = new Map<string, Buffer>();
  const { load } = mttGalleryPreviews();
  if (typeof load !== 'function') throw new Error('Missing gallery build hook');
  const source = await Reflect.apply(
    load,
    {
      emitFile(asset: { name: string; source: Buffer }) {
        assets.set(asset.name, asset.source);
        return 'preview' + assets.size;
      },
    },
    [id]
  );
  return { source, assets };
}

it.each([
  ['00', 240],
  ['feature-001', 128],
] as const)('encodes %s only for gallery requests', async (name, width) => {
  const path = resolve(gallery, name + '.webp');
  expect((await compile(path)).source).toBeNull();
  const { source, assets } = await compile(path + '?mtt-gallery&import');
  expect(source).toContain('webp:import.meta.ROLLUP_FILE_URL_preview1');
  expect(source).toContain('avif:import.meta.ROLLUP_FILE_URL_preview2');
  const size = (await stat(path)).size;
  for (const format of ['webp', 'avif']) {
    const data = assets.get('gallery-' + name + '.' + format);
    expect(data?.length).toBeLessThan(size);
    const metadata = await sharp(data).metadata();
    expect(metadata.width).toBe(width);
    expect(metadata.format).toBe(format === 'avif' ? 'heif' : 'webp');
    if (name.startsWith('feature-')) expect(metadata.hasAlpha).toBe(true);
  }
});
it('leaves external artwork and unrelated images alone', async () => {
  for (const path of [
    resolve('tests/fixtures/external-art/00.webp'),
    resolve(gallery, 'user.webp'),
  ]) {
    expect(await compile(path + '?mtt-gallery')).toEqual({ source: null, assets: new Map() });
  }
});
