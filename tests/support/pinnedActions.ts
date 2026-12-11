// The commit each action tag was pinned to on 2026-12-11 (security programme
// lane X2: every `uses:` is a full commit SHA plus its release as a trailing
// comment, enforced by scripts/ci/check-actions-pinned.mjs). Tests that used
// to compare a workflow's `uses:` with a mutable tag compare with the pinned
// reference instead. Bumping a pin means updating this map in the same change.
const PINS: Record<string, [string, string]> = {
  'actions/checkout@v4': ['actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'v4.4.0'],
  'actions/checkout@v5': ['actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09', 'v5.1.0'],
  'actions/checkout@v7.0.1': [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'v7.0.1',
  ],
  'actions/setup-node@v4': [
    'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
    'v4.4.0',
  ],
  'actions/setup-node@v6': [
    'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38',
    'v6.5.0',
  ],
  'actions/upload-artifact@v4': [
    'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
    'v4.6.2',
  ],
  'actions/upload-artifact@v6': [
    'actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f',
    'v6.0.0',
  ],
  'actions/cache@v4': ['actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830', 'v4.3.0'],
  'actions/cache@v5': ['actions/cache@caa296126883cff596d87d8935842f9db880ef25', 'v5.1.0'],
  'actions/cache/restore@v4': [
    'actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830',
    'v4.3.0',
  ],
  'actions/cache/save@v4': [
    'actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830',
    'v4.3.0',
  ],
  'actions/setup-python@v5': [
    'actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065',
    'v5.6.0',
  ],
  'actions/github-script@v7': [
    'actions/github-script@f28e40c7f34bde8b3046d885e986cb6290c5673b',
    'v7.1.0',
  ],
  'actions/download-artifact@v4': [
    'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093',
    'v4.3.0',
  ],
  'actions/download-artifact@v7': [
    'actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131',
    'v7.0.0',
  ],
  'actions/create-github-app-token@v1': [
    'actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547',
    'v1.12.0',
  ],
  'actions/create-github-app-token@v3': [
    'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc',
    'v3.4.0',
  ],
  'actions/stale@v9': ['actions/stale@5bef64f19d7facfb25b37b414482c7164d639639', 'v9.1.0'],
  'webfactory/ssh-agent@v0.9.0': [
    'webfactory/ssh-agent@dc588b651fe13675774614f8e6a936a468676387',
    'v0.9.0',
  ],
  'docker/setup-buildx-action@v3': [
    'docker/setup-buildx-action@8d2750c68a42422c14e847fe6c8ac0403b4cbd6f',
    'v3.12.0',
  ],
  'docker/login-action@v3': [
    'docker/login-action@c94ce9fb468520275223c153574b00df6fe4bcc9',
    'v3.7.0',
  ],
  'docker/build-push-action@v6': [
    'docker/build-push-action@10e90e3645eae34f1e60eeb005ba3a3d33f178e8',
    'v6.19.2',
  ],
};

/** 'actions/setup-node@v4' -> 'actions/setup-node@<sha>' as the workflows carry it (after YAML parsing). */
export function pinned(tagRef: string): string {
  const pin = PINS[tagRef];
  if (!pin) throw new Error(`no pin recorded for ${tagRef}`);
  return pin[0];
}

/** The full workflow text of a pinned line's value: '<action>@<sha> # <version>'. */
export function pinnedLine(tagRef: string): string {
  const pin = PINS[tagRef];
  if (!pin) throw new Error(`no pin recorded for ${tagRef}`);
  return `${pin[0]} # ${pin[1]}`;
}

/** pinnedLine escaped for use inside a RegExp source. */
export function pinnedSource(tagRef: string): string {
  return pinnedLine(tagRef).replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}

const TAG_OF_PIN = new Map(Object.entries(PINS).map(([tag, [ref]]) => [ref, tag]));

/**
 * For tests that fingerprint a whole parsed workflow against hashes reviewed
 * before the 2026-12-11 pinning: every `uses:` value this map pinned is read
 * back as the tag it was pinned from, so the reviewed fingerprints still hold.
 * A reference that was already a SHA before 2026-12-11 is left alone. The pins
 * themselves are enforced by scripts/ci/check-actions-pinned.mjs.
 */
export function unpinUses<T>(doc: T): T {
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      const o = node as Record<string, unknown>;
      for (const [k, v] of Object.entries(o)) {
        if (k === 'uses' && typeof v === 'string' && TAG_OF_PIN.has(v)) o[k] = TAG_OF_PIN.get(v);
        else walk(v);
      }
    }
  };
  walk(doc);
  return doc;
}

/**
 * True when a parsed `uses:` is the tag or its pinned commit. For tests that
 * read a workflow in Club Arena's locked release-custody area, which stays on
 * its tag until the release custodian pins it (.github/actions-pin-pending.json),
 * and must keep passing once the custodian does.
 */
export function sameAction(value: unknown, tagRef: string): boolean {
  return value === tagRef || value === pinned(tagRef);
}
