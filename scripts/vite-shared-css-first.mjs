/**
 * A SHARED STYLESHEET LOADS BEFORE THE STYLES WRITTEN ON TOP OF IT (2026-12-23).
 *
 * A stylesheet two on-demand chunks import becomes a chunk of its own holding
 * nothing but CSS. Vite removes that empty JavaScript chunk and ADDS its
 * stylesheet to the end of each importer's list (vite:css-post,
 * generateBundle), so the browser appends it after the importer's own sheet.
 * Every rule the page wrote over the shared kit at equal specificity then
 * loses, in production only: the dev server and every fixture load them in the
 * order they are imported. That order is what squashed the Game Lobby.
 *
 * A chunk's own stylesheet is therefore listed last, exactly as Vite already
 * does for a shared chunk that also carries JavaScript. The shared ones keep
 * their order among themselves.
 */

/** Shared sheets first, in the order they were listed; the chunk's own last. */
export function sharedCssFirst(listed, own) {
  const ownSheets = new Set(own);
  return [
    ...listed.filter((file) => !ownSheets.has(file)),
    ...listed.filter((file) => ownSheets.has(file)),
  ];
}

export function sharedCssFirstPlugins() {
  /** Chunk file name -> the sheets it emitted itself, before Vite merges any in. */
  let own = new Map();
  return [
    {
      name: 'club-arena-shared-css-first:own',
      apply: 'build',
      /* The preload list is written after the chunk hash is final, so the same
         sources would publish different bytes at an address the append-only
         origin already serves. The policy is part of the chunk's identity. */
      augmentChunkHash() {
        return 'shared-css-first:1';
      },
      generateBundle: {
        order: 'pre',
        handler(_options, bundle) {
          own = new Map();
          for (const chunk of Object.values(bundle))
            if (chunk.type === 'chunk')
              own.set(chunk.fileName, [...(chunk.viteMetadata?.importedCss ?? [])]);
        },
      },
    },
    {
      name: 'club-arena-shared-css-first',
      apply: 'build',
      /* After vite:css-post has merged the shared sheets in, before
         vite:build-import-analysis reads the list into the preload map. */
      enforce: 'post',
      generateBundle(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk' || !chunk.viteMetadata) continue;
          const sheets = chunk.viteMetadata.importedCss;
          if (sheets.size < 2) continue;
          const mine = own.get(chunk.fileName);
          if (!mine) this.error(`No stylesheet record for ${chunk.fileName}.`);
          const ordered = sharedCssFirst([...sheets], mine);
          sheets.clear();
          for (const file of ordered) sheets.add(file);
        }
      },
    },
  ];
}
