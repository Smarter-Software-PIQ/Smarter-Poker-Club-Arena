#!/usr/bin/env python3
"""Build the Avatar Gallery's head tiles from the World Hub's original art.

    python3 scripts/build-avatar-heads.py <world-hub checkout>

The table shows head and shoulders only: src/components/table/seatPortrait.ts
holds that window for every avatar, measured on the 250x340 table art. This
reads the SAME window, finds it on the 1024px original, and writes one square
tile per avatar, so the gallery shows what the table shows and stays sharp at
a third-of-a-phone-screen size. Tiles live in a folder named after the art
revision; a new revision is a new folder, never an overwritten address.
Needs Pillow and numpy.
"""
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SIDE = 512


def solid_box(alpha):
    solid = alpha >= 16
    rows = np.where(solid.any(1))[0]
    cols = np.where(solid.any(0))[0]
    return rows[0], rows[-1] + 1, cols[0], cols[-1] + 1


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    hub = Path(sys.argv[1]) / 'public' / 'avatars'
    table = ROOT / 'src/components/table'
    windows = dict(
        re.findall(r'^  ((?:free|vip)_\w+): (\d+),', (table / 'seatPortrait.ts').read_text(), re.M)
    )
    crowns = dict(
        re.findall(
            r"^  '((?:free|vip)_\w+)@2x\.webp': ([\d.]+),",
            (table / 'avatarCrownBounds.ts').read_text(),
            re.M,
        )
    )
    revision = re.search(
        r"AVATAR_ART_REVISION = '(\w+)'", (ROOT / 'src/lib/avatarArtRevision.ts').read_text()
    ).group(1)
    out = ROOT / 'public/images/avatar-heads' / revision
    out.mkdir(parents=True, exist_ok=True)
    for key, crown in sorted(crowns.items()):
        tier, slug = key.split('_', 1)
        small = np.array(Image.open(hub / 'table' / f'{key}@2x.webp').convert('RGBA'))[..., 3]
        art = Image.open(hub / tier / f'{slug}.webp').convert('RGBA')
        alpha = np.array(art)[..., 3]
        height = int(windows.get(key, 53)) / 100
        start = min(1 - height, max(0, float(crown) - 0.012))
        s_top, s_bottom, _, _ = solid_box(small)
        a_top, a_bottom, _, _ = solid_box(alpha)
        scale = (a_bottom - a_top) / (s_bottom - s_top)
        top = a_top + (start * small.shape[0] - s_top) * scale
        side = height * small.shape[0] * scale
        # Centre on the head, not on a raised torch, a sword or a tail.
        band = alpha[max(0, round(top + side * 0.1)) : round(top + side * 0.5)] >= 128
        weight = band.sum(0)
        centre = (weight * np.arange(len(weight))).sum() / weight.sum()
        box = tuple(round(v) for v in (centre - side / 2, top, centre + side / 2, top + side))
        tile = art.crop(box)
        if tile.width > SIDE:
            tile = tile.resize((SIDE, SIDE), Image.LANCZOS)
        tile.save(out / f'{key}.webp', quality=78, alpha_quality=80, method=4)
    print(f'{len(crowns)} tiles in {out.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
