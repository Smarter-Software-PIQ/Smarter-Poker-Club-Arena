/**
 * EVERY CHANGED PICTURE AND DATA FILE OPENS (2026-12-27, owner order).
 *
 * Dan: "IT STILL NEEDS TO RUN THE BASIC TESTS TO INSURE THAT ITS NOT CORRUPTED, BROKEN OR HAS
 * TYPESCRIPT ERRORS, NO MERGE SHOULD EVER HAVE ZERO CHECKS!" Code is parsed and compiled elsewhere;
 * nothing opened a picture. A truncated upload, an empty file or a page saved under a .webp name
 * merged as "a picture". Each changed one is decoded in full here, and each changed .json is read.
 *
 *   node scripts/ci/changed-files-open.mjs            the change this pull request makes
 *   node scripts/ci/changed-files-open.mjs <path>...  these files
 * exit 0 all open; 1 one does not; 3 could not tell.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PICTURE = /\.(png|jpe?g|webp|avif|gif|svg)$/i;
const FORMAT = {
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  webp: 'webp',
  avif: 'heif',
  gif: 'gif',
  svg: 'svg',
};
/** Written with comments, or broken on purpose for a test. */
const NOT_PLAIN_JSON = /(?:^|\/)tsconfig[^/]*\.json$|(?:^|\/)fixtures\/|^\.vscode\//;
/** Files a browser loads as they are: an empty one is always a mistake. */
const SERVED = /^public\/.+\.(?:mp4|webm|mp3|m4a|wav|ogg|woff2?|ttf|otf|glb|css|js)$/i;

/** Why each of `files` does not open; empty when all do. */
export async function brokenFiles(root, files) {
  const broken = [];
  for (const file of files) {
    const path = resolve(root, file);
    if (!existsSync(path) || !statSync(path).isFile()) continue; // removed by this change
    const picture = PICTURE.exec(file)?.[1].toLowerCase();
    try {
      if ((picture || SERVED.test(file)) && !statSync(path).size) throw new Error('it is empty');
      if (picture && !/(?:^|\/)fixtures\//.test(file)) {
        const { default: sharp } = await import('sharp');
        const image = sharp(path, { failOn: 'truncated', limitInputPixels: false });
        const { format } = await image.metadata();
        if (format !== FORMAT[picture])
          throw new Error(`it is named .${picture} and holds ${format}`);
        await image.raw().toBuffer(); // every pixel, not only the header
      } else if (file.endsWith('.json') && !NOT_PLAIN_JSON.test(file))
        JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
      broken.push(`${file}: ${error.message.split('\n')[0]}`);
    }
  }
  return broken;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const named = process.argv.slice(2);
    const files = named.length
      ? named
      : execFileSync(
          'git',
          [
            'diff',
            '--no-renames',
            '--name-only',
            '-z',
            '--diff-filter=ACM',
            process.env.CHANGED_SINCE || 'HEAD^1',
            'HEAD',
          ],
          { encoding: 'utf8', maxBuffer: 1 << 28 }
        )
          .split('\0')
          .filter(Boolean);
    const broken = await brokenFiles(process.cwd(), files);
    for (const line of broken) console.error(`::error::This file does not open. ${line}`);
    console.log(`${files.length} changed file(s) looked at; ${broken.length} do not open.`);
    process.exitCode = broken.length ? 1 : 0;
  } catch (error) {
    console.error(`Could not tell: ${error.message}`);
    process.exitCode = 3;
  }
}
