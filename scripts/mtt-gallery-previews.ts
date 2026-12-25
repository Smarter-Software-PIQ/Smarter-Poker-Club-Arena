import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Plugin } from 'vite';

// Only the editor opts into derivatives. Never use a small preview to paint
// a card, render a PNG, inspect artwork quality or process a private upload.
export function mttGalleryPreviews(): Plugin {
  return {
    name: 'mtt-gallery-previews',
    enforce: 'pre',
    apply: 'build',
    async load(id) {
      const [file, query] = id.split('?');
      if (
        !query ||
        !new URLSearchParams(query).has('mtt-gallery') ||
        !/\/src\/components\/tournament\/mtt-art\/(?:\d{2}|(?:library|feature)-\d{3})\.webp$/.test(
          file
        )
      )
        return null;
      const sharp = (await import('sharp')).default;
      const name = basename(file, '.webp');
      const input = await readFile(file);
      const width = name.startsWith('feature-') ? 128 : 240;
      const resize = () => sharp(input).resize({ width, withoutEnlargement: true });
      const webp = await resize().webp({ quality: 82 }).toBuffer();
      const avif = await resize().avif({ quality: 58, effort: 2 }).toBuffer();
      const emit = (format: string, source: Buffer) => {
        const ref = this.emitFile({
          type: 'asset',
          name: 'gallery-' + name + '.' + format,
          source,
        });
        return 'import.meta.ROLLUP_FILE_URL_' + ref;
      };
      // Reuse the original when encoding a thumbnail would cost more bytes.
      const fallback = webp.length < input.length ? emit('webp', webp) : 'null';
      const preferred =
        avif.length < Math.min(webp.length, input.length) ? emit('avif', avif) : 'null';
      return 'export default {webp:' + fallback + ',avif:' + preferred + '};';
    },
  };
}
